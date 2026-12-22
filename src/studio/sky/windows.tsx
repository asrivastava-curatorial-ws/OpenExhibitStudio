// The Sky workspace's windows: place, date and time, sky and view, search, the show's steps, fulldome masters
// (and their videos) and what visitors may do.

import { useEffect, useState } from 'preact/hooks';
import type { Dome, Sky, SkyLook, SkyPlace, SkyStep } from '../../shared/model';
import { newId } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { saveFile } from '../../shared/api';
import { Check, Field, Modal, Num, Range, Select, Text, errorToast, toast } from '../../ui/kit';
import { assetsOf, doc, scene, update } from '../state';
import { PLACES } from '../../engine/sky/player';
import { PROJECTIONS } from '../../engine/sky/proj';
import { nextEclipses, nextMoonPhase, riseSet } from '../../engine/sky/astro';
import { DomeFrames, DomeView } from '../../engine/sky/dome';
import { holoRenderer } from '../../engine/holo/holo';
import { imageOf } from '../../engine/sky/layer';
import { assetUrl } from '../../shared/api';
import { canvasPng, encodeVideo, pngSequence, recordVideo, videoSupport } from '../../engine/anim/movie';
import { changeLook, changeSky, currentSky, domePreview, skyPlayer, tick, win } from './workspace';

export type WinId = 'place' | 'time' | 'view' | 'search' | 'show' | 'dome' | 'visitors';

export function Windows(p: { which: WinId }) {
  void tick.value;
  const s = currentSky();
  const pl = skyPlayer.value;
  if (!s || !pl) return null;
  switch (p.which) {
    case 'place': return <PlaceWin s={s} />;
    case 'time': return <TimeWin s={s} />;
    case 'view': return <ViewWin s={s} />;
    case 'search': return <SearchWin />;
    case 'show': return <ShowWin s={s} />;
    case 'dome': return <DomeWin s={s} />;
    case 'visitors': return <VisitorsWin s={s} />;
  }
}

// ---------------------------------------------------------------- place

function PlaceWin(p: { s: Sky }) {
  const [q, setQ] = useState('');
  const pl = skyPlayer.value!;
  const place = p.s.place;
  const set = (patch: Partial<SkyPlace>) => {
    changeSky((x) => void (x.place = { ...x.place, ...patch }), 'place');
    pl.place = { ...pl.place, ...patch };
  };
  const list = PLACES.filter((x) => x.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div class="sk-pane">
      <h3>Place</h3>
      <Field label="Name"><Text value={place.name} onChange={(v) => set({ name: v })} /></Field>
      <div class="grid2">
        <Field label="Latitude (° N +, S −)"><Num value={place.lat} min={-90} max={90} step={0.0001} onChange={(v) => set({ lat: v })} /></Field>
        <Field label="Longitude (° E +, W −)"><Num value={place.lon} min={-180} max={180} step={0.0001} onChange={(v) => set({ lon: v })} /></Field>
        <Field label="Height (m)"><Num value={place.elevation} min={-500} max={9000} onChange={(v) => set({ elevation: v })} /></Field>
        <Field label="Hours from UTC"><Num value={place.utcOffset} min={-12} max={14} step={0.25} onChange={(v) => set({ utcOffset: v })} /></Field>
      </div>
      <Field label="Choose a place"><Text value={q} onChange={setQ} placeholder="Filter…" live /></Field>
      <div class="sk-list">
        {list.map((x) => (
          <button key={x.name} class={`sk-item${x.name === place.name ? ' on' : ''}`} onClick={() => set({ ...x })}>
            <span>{x.name}</span><span class="muted small mono">{x.lat.toFixed(2)}, {x.lon.toFixed(2)}</span>
          </button>
        ))}
      </div>
      <p class="hint">The sky is computed for this place (its horizon, what rises and sets); times show in its hours from UTC.</p>
    </div>
  );
}

// ---------------------------------------------------------------- date and time

function localInput(ms: number, off: number): string {
  const t = new Date(ms + off * 3600e3);
  return t.toISOString().slice(0, 19);
}

const RATES: [string, string][] = [['-3600', '◀ an hour a second'], ['-60', '◀ a minute a second'], ['-1', '◀ real time backwards'], ['0', 'Stopped'], ['1', 'Real time'], ['10', '×10'], ['60', 'A minute a second'], ['600', '10 minutes a second'], ['3600', 'An hour a second'], ['86400', 'A day a second']];

function TimeWin(p: { s: Sky }) {
  const pl = skyPlayer.value!;
  const off = pl.place.utcOffset;
  const [events, setEvents] = useState<[string, Date][]>([]);
  useEffect(() => {
    try {
      const from = pl.date;
      const out: [string, Date][] = [];
      const sun = riseSet('Sun', pl.place, from);
      if (sun.rise) out.push(['Sunrise', sun.rise]);
      if (sun.set) out.push(['Sunset', sun.set]);
      const moon = riseSet('Moon', pl.place, from);
      if (moon.rise) out.push(['Moonrise', moon.rise]);
      if (moon.set) out.push(['Moonset', moon.set]);
      for (const [name, ph] of [['New Moon', 0], ['First quarter', 90], ['Full Moon', 180], ['Last quarter', 270]] as [string, number][]) {
        const d = nextMoonPhase(ph, from);
        if (d) out.push([name, d]);
      }
      const ec = nextEclipses(from, pl.place);
      out.push([`Lunar eclipse (${ec.lunar.kind})`, ec.lunar.peak]);
      if (ec.solar) out.push([`Solar eclipse here (${ec.solar.kind})`, ec.solar.peak]);
      out.sort((a, b) => a[1].getTime() - b[1].getTime());
      setEvents(out);
    } catch {
      setEvents([]);
    }
  }, [Math.floor(pl.dateMs / 3600e3), pl.place.lat, pl.place.lon]);
  const jump = (ms: number) => (pl.dateMs = ms);
  return (
    <div class="sk-pane">
      <h3>Date and time</h3>
      <Field label={`At the place (UTC${off >= 0 ? '+' : ''}${off})`}>
        <input type="datetime-local" step="1" value={localInput(pl.dateMs, off)} onChange={(e) => {
          const ms = Date.parse(`${e.currentTarget.value}Z`);
          if (Number.isFinite(ms)) jump(ms - off * 3600e3);
        }} />
      </Field>
      <div class="row sk-steps">
        {([['−1 d', -86400e3], ['−1 h', -3600e3], ['−10 min', -600e3], ['+10 min', 600e3], ['+1 h', 3600e3], ['+1 d', 86400e3]] as [string, number][]).map(([l, d]) => <button key={l} class="small" onClick={() => jump(pl.dateMs + d)}>{l}</button>)}
        <button class="small" onClick={() => pl.button('now')}>Now</button>
      </div>
      <Field label="Time runs"><Select value={String(pl.rate) as string} onChange={(v) => (pl.rate = Number(v))} options={RATES.some(([v]) => Number(v) === pl.rate) ? RATES : [...RATES, [String(pl.rate), `×${pl.rate}`]]} /></Field>
      <h4>When the sky opens</h4>
      <Field label="The clock starts">
        <Select value={p.s.time.mode} onChange={(v) => changeSky((x) => void (x.time = { ...x.time, mode: v }))} options={[['now', 'At the time it is (now)'], ['set', 'At a set date and time']]} />
      </Field>
      {p.s.time.mode === 'set' && <p class="small">Starts at {new Date(Date.parse(p.s.time.date) + off * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}</p>}
      <div class="row">
        <button class="small" onClick={() => changeSky((x) => void (x.time = { mode: 'set', date: new Date(pl.dateMs).toISOString(), rate: pl.rate }))}>Start at this moment</button>
        <button class="small" onClick={() => changeSky((x) => void (x.time = { ...x.time, rate: pl.rate }))}>Start at this speed</button>
      </div>
      <h4>Coming up</h4>
      <div class="sk-list">
        {events.map(([name, d]) => (
          <button key={name + d.getTime()} class="sk-item" onClick={() => jump(d.getTime())}>
            <span>{name}</span><span class="muted small mono">{localInput(d.getTime(), off).replace('T', ' ').slice(0, 16)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sky and view

const MARKS: [keyof SkyLook, string][] = [
  ['stars', 'Stars'], ['starNames', 'Star names'], ['constellationLines', 'Constellation lines'], ['constellationNames', 'Constellation names'],
  ['constellationBounds', 'Constellation boundaries'], ['planets', 'Planets'], ['planetNames', 'Planet names'], ['dsos', 'Deep-sky objects'], ['dsoNames', 'Deep-sky names'],
  ['atmosphere', 'Atmosphere'], ['ground', 'Ground'], ['cardinal', 'Compass points'], ['gridEquatorial', 'Equatorial grid'], ['gridAzimuthal', 'Azimuthal grid'],
  ['ecliptic', 'Ecliptic'], ['equator', 'Celestial equator'], ['meridian', 'Meridian'], ['horizonLine', 'Horizon line'], ['refraction', 'Refraction'], ['nightMode', 'Night mode (red)'],
];

function ViewWin(p: { s: Sky }) {
  const pl = skyPlayer.value!;
  const s = p.s, l = pl.look;
  const images = assetsOf('image');
  return (
    <div class="sk-pane">
      <h3>Sky and view</h3>
      <div class="grid2">
        <Field label="Projection"><Select value={s.projection} onChange={(v) => changeSky((x) => void (x.projection = v))} options={PROJECTIONS} /></Field>
        <Field label="Field of view (°)"><Num value={Math.round(pl.view.fov * 100) / 100} min={0.5} max={360} onChange={(v) => pl.zoomTo(v)} /></Field>
      </div>
      <div class="row">
        <button class="small" onClick={() => changeSky((x) => void (x.view = { ...pl.view }))}>Start with this view</button>
        <button class="small" onClick={() => pl.lookAt({ az: 180, alt: 35, fov: 90 })}>South</button>
        <button class="small" onClick={() => pl.lookAt({ az: 0, alt: 35, fov: 90 })}>North</button>
        <button class="small" onClick={() => pl.lookAt({ az: pl.view.az, alt: 90, fov: 180 })}>Overhead</button>
      </div>
      <Check value={s.dome.on} onChange={(v) => changeSky((x) => void (x.dome = { ...x.dome, on: v }))} label="Dome master (fisheye looking up, front at the bottom)" />
      {s.dome.on && (
        <div class="grid3">
          <Field label="Dome (°)"><Num value={s.dome.fov} min={90} max={360} onChange={(v) => changeSky((x) => void (x.dome = { ...x.dome, fov: v }))} /></Field>
          <Field label="Tilt (°)"><Num value={s.dome.tilt} min={0} max={60} onChange={(v) => changeSky((x) => void (x.dome = { ...x.dome, tilt: v }))} /></Field>
          <Field label="Front (az °)"><Num value={s.dome.front} min={0} max={360} onChange={(v) => changeSky((x) => void (x.dome = { ...x.dome, front: v }))} /></Field>
        </div>
      )}
      <h4>Stars</h4>
      <div class="grid2">
        <Field label={`Size ${l.starScale.toFixed(2)}`}><Range value={l.starScale} min={0.3} max={3} step={0.05} onChange={(v) => changeLook({ starScale: v }, 'stars')} showValue={false} /></Field>
        <Field label={`Brightness ${l.starBright.toFixed(2)}`}><Range value={l.starBright} min={0.2} max={3} step={0.05} onChange={(v) => changeLook({ starBright: v }, 'starb')} showValue={false} /></Field>
        <Field label={`Twinkling ${l.twinkle.toFixed(2)}`}><Range value={l.twinkle} min={0} max={1.5} step={0.05} onChange={(v) => changeLook({ twinkle: v }, 'tw')} showValue={false} /></Field>
        <Field label="Faintest shown (mag; 0 as the sky allows)"><Num value={l.magLimit} min={0} max={8.5} step={0.1} onChange={(v) => changeLook({ magLimit: v })} /></Field>
      </div>
      <div class="grid2">
        <Field label={`Milky Way ${l.milkyWay.toFixed(2)}`}><Range value={l.milkyWay} min={0} max={3} step={0.05} onChange={(v) => changeLook({ milkyWay: v }, 'mw')} showValue={false} /></Field>
        <Field label={`Light pollution: Bortle ${l.lightPollution}`}><Range value={l.lightPollution} min={1} max={9} step={1} onChange={(v) => changeLook({ lightPollution: v }, 'lp')} showValue={false} /></Field>
        <Field label={`Text size ${l.labelScale.toFixed(2)}`}><Range value={l.labelScale} min={0.5} max={3} step={0.05} onChange={(v) => changeLook({ labelScale: v }, 'ls')} showValue={false} /></Field>
        <Field label={`Line width ${l.lineWidth.toFixed(2)}`}><Range value={l.lineWidth} min={0.5} max={5} step={0.1} onChange={(v) => changeLook({ lineWidth: v }, 'lw')} showValue={false} /></Field>
      </div>
      <h4>Shown</h4>
      <div class="sk-checks">
        {MARKS.map(([k, label]) => <Check key={k} value={!!l[k]} onChange={(v) => changeLook({ [k]: v } as Partial<SkyLook>)} label={label} />)}
      </div>
      <h4>Landscape</h4>
      <div class="grid2">
        <Field label="Panorama (transparent sky)"><Select value={s.landscape?.asset ?? ''} onChange={(v) => changeSky((x) => void (x.landscape = v ? { asset: v, north: x.landscape?.north ?? 0 } : undefined))} options={[['', '(plain ground)'], ...images.map((a) => [a.id, a.name] as [string, string])]} /></Field>
        {s.landscape && <Field label="Its middle faces (az °)"><Num value={s.landscape.north} min={-360} max={360} onChange={(v) => changeSky((x) => void (x.landscape = { ...x.landscape!, north: v }))} /></Field>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- search

const QUICK = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Sirius', 'Polaris', 'Vega', 'Betelgeuse', 'Orion', 'Ursa Major', 'Scorpius', 'Crux', 'M31', 'M42', 'M45', 'M13', 'M57'];

function SearchWin() {
  const pl = skyPlayer.value!;
  const [q, setQ] = useState('');
  const go = (name: string) => {
    if (!pl.goto(name)) toast(`Nothing called “${name}”`, 'warn');
  };
  const sugg = pl.suggest(q);
  return (
    <div class="sk-pane">
      <h3>Search</h3>
      <input class="sk-search" autoFocus value={q} placeholder="A star, planet, constellation, M31…" onInput={(e) => setQ(e.currentTarget.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') go(sugg[0] && !pl.find(q) ? sugg[0] : q);
          else if (e.key === 'Escape') {
            e.currentTarget.blur();
            win.value = '';
          }
        }} />
      <div class="sk-list">
        {sugg.map((x) => <button key={x} class="sk-item" onClick={() => go(x)}>{x}</button>)}
      </div>
      <h4>Often looked for</h4>
      <div class="sk-chips">
        {QUICK.map((x) => <button key={x} class="small" onClick={() => go(x)}>{x}</button>)}
      </div>
      <p class="hint">Click something in the sky to choose it; double-click or Space centres on it and follows it; / zooms in on it.</p>
    </div>
  );
}

// ---------------------------------------------------------------- the show

function ShowWin(p: { s: Sky }) {
  const pl = skyPlayer.value!;
  const s = p.s;
  const [sel, setSel] = useState(s.steps[0]?.id ?? '');
  const step = s.steps.find((x) => x.id === sel);
  const setStep = (fn: (x: SkyStep) => void, key = '') => changeSky((x) => {
    const st = x.steps.find((y) => y.id === sel);
    if (st) fn(st);
  }, key ? `${sel}:${key}` : '');
  const capture = (): SkyStep => ({
    id: newId('ST'), title: `Step ${s.steps.length + 1}`, duration: 10, move: 3, date: new Date(pl.dateMs).toISOString(), rate: pl.rate,
    view: { az: Math.round(pl.view.az * 10) / 10, alt: Math.round(pl.view.alt * 10) / 10, fov: Math.round(pl.view.fov * 10) / 10 },
    ...(pl.sel && pl.follow ? { target: pl.info()[0] } : {}),
  });
  const sounds = assetsOf('audio');
  return (
    <div class="sk-pane">
      <h3>Show</h3>
      <div class="row">
        <button class="primary small" onClick={() => pl.play(Math.max(0, s.steps.findIndex((x) => x.id === sel)))}>▶ Play{step ? ' from here' : ''}</button>
        <button class="small" onClick={() => pl.prev()}>⏮</button>
        <button class="small" onClick={() => pl.next()}>⏭</button>
        <button class="small" onClick={() => pl.stop()}>■ Stop</button>
      </div>
      <div class="row">
        <Check value={s.show.autoplay} onChange={(v) => changeSky((x) => void (x.show = { ...x.show, autoplay: v }))} label="Plays by itself in exhibits" />
        <Check value={s.show.loop} onChange={(v) => changeSky((x) => void (x.show = { ...x.show, loop: v }))} label="Loops" />
      </div>
      <div class="sk-list sk-stepl">
        {s.steps.map((x, i) => (
          <button key={x.id} class={`sk-item${x.id === sel ? ' on' : ''}${pl.show?.index === i ? ' playing' : ''}`} onClick={() => setSel(x.id)}>
            <span>{i + 1}. {x.title}</span><span class="muted small mono">{x.duration ? `${x.duration}s` : 'waits'}</span>
          </button>
        ))}
      </div>
      <div class="row">
        <button class="small" onClick={() => {
          const st = capture();
          changeSky((x) => void x.steps.push(st));
          setSel(st.id);
        }}>+ Step from what is shown</button>
        {step && <button class="small" onClick={() => {
          const c = capture();
          setStep((x) => Object.assign(x, { date: c.date, rate: c.rate, view: c.view, target: c.target }));
        }}>Update from what is shown</button>}
        {step && <button class="small danger" onClick={() => {
          changeSky((x) => void (x.steps = x.steps.filter((y) => y.id !== sel)));
          setSel('');
        }}>Delete</button>}
        {step && <button class="small" title="Earlier" onClick={() => changeSky((x) => {
          const i = x.steps.findIndex((y) => y.id === sel);
          if (i > 0) [x.steps[i - 1], x.steps[i]] = [x.steps[i], x.steps[i - 1]];
        })}>↑</button>}
        {step && <button class="small" title="Later" onClick={() => changeSky((x) => {
          const i = x.steps.findIndex((y) => y.id === sel);
          if (i >= 0 && i < x.steps.length - 1) [x.steps[i + 1], x.steps[i]] = [x.steps[i], x.steps[i + 1]];
        })}>↓</button>}
      </div>
      {step && (
        <div class="sk-step">
          <Field label="Title"><Text value={step.title} onChange={(v) => setStep((x) => void (x.title = v))} /></Field>
          <div class="grid2">
            <Field label="Lasts (s; 0 waits for a tap or GO)"><Num value={step.duration} min={0} max={3600} onChange={(v) => setStep((x) => void (x.duration = v))} /></Field>
            <Field label="Moving there takes (s)"><Num value={step.move} min={0} max={120} step={0.5} onChange={(v) => setStep((x) => void (x.move = v))} /></Field>
          </div>
          <Field label="The clock">
            <Select value={step.date ? 'set' : step.advance ? 'advance' : 'keep'} onChange={(v) => setStep((x) => {
              x.date = v === 'set' ? new Date(pl.dateMs).toISOString() : undefined;
              x.advance = v === 'advance' ? 1 : undefined;
            })} options={[['keep', 'Goes on'], ['set', 'Set to a date and time'], ['advance', 'Moves on by some hours']]} />
          </Field>
          {step.date && <Field label="Date and time (UTC)"><Text mono value={step.date} onChange={(v) => setStep((x) => void (x.date = v))} /></Field>}
          {step.advance !== undefined && <Field label="Hours (− back)"><Num value={step.advance} min={-87600} max={87600} step={0.25} onChange={(v) => setStep((x) => void (x.advance = v))} /></Field>}
          <Field label="Time runs from here"><Select value={step.rate === undefined ? '' : String(step.rate)} onChange={(v) => setStep((x) => void (x.rate = v === '' ? undefined : Number(v)))} options={[['', '(as it was)'], ...RATES]} /></Field>
          <Field label="Look at (follow) — a name"><Text value={step.target ?? ''} placeholder="Jupiter, Orion, M42…" onChange={(v) => setStep((x) => void (x.target = v.trim() || undefined))} /></Field>
          {step.view && (
            <div class="grid3">
              <Field label="Az (°)"><Num value={step.view.az} min={0} max={360} onChange={(v) => setStep((x) => void (x.view = { ...x.view!, az: v }))} /></Field>
              <Field label="Alt (°)"><Num value={step.view.alt} min={-90} max={90} onChange={(v) => setStep((x) => void (x.view = { ...x.view!, alt: v }))} /></Field>
              <Field label="FOV (°)"><Num value={step.view.fov} min={0.5} max={360} onChange={(v) => setStep((x) => void (x.view = { ...x.view!, fov: v }))} /></Field>
            </div>
          )}
          <Field label="Caption"><textarea class="sk-text" value={step.caption ?? ''} onInput={(e) => setStep((x) => void (x.caption = e.currentTarget.value || undefined), 'cap')} onKeyDown={(e) => e.stopPropagation()} /></Field>
          <Field label="Sound"><Select value={step.sound ?? ''} onChange={(v) => setStep((x) => void (x.sound = v || undefined))} options={[['', '(none)'], ...sounds.map((a) => [a.id, a.name] as [string, string])]} /></Field>
          <h4>Shown from this step</h4>
          <div class="sk-checks">
            {(['constellationLines', 'constellationNames', 'constellationBounds', 'starNames', 'planetNames', 'dsos', 'atmosphere', 'ground', 'gridEquatorial', 'gridAzimuthal', 'ecliptic', 'equator', 'meridian'] as (keyof SkyLook)[]).map((k) => {
              const v = step.look?.[k];
              return (
                <label key={k} class="sk-tri">
                  <select value={v === undefined ? '' : v ? 'on' : 'off'} onChange={(e) => {
                    const val = e.currentTarget.value;
                    setStep((x) => {
                      const lk = { ...(x.look ?? {}) } as Record<string, unknown>;
                      if (val === '') delete lk[k];
                      else lk[k] = val === 'on';
                      x.look = Object.keys(lk).length ? (lk as Partial<SkyLook>) : undefined;
                    });
                  }}>
                    <option value="">as before</option><option value="on">on</option><option value="off">off</option>
                  </select>
                  <span>{MARKS.find(([m]) => m === k)?.[1]}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
      <p class="hint">In exhibits, media actions on the sky layer play, pause, restart, or go to a step number (or to an object by its name); cues can run them.</p>
    </div>
  );
}

// ---------------------------------------------------------------- fulldome

function DomeWin(p: { s: Sky }) {
  const domes = doc.value?.domes ?? [];
  const [sel, setSel] = useState(domes[0]?.id ?? '');
  const [exporting, setExporting] = useState(false);
  const d = domes.find((x) => x.id === sel);
  const setDome = (fn: (x: Dome) => void, key = '') => update((dd) => {
    const x = dd.domes?.find((y) => y.id === sel);
    if (x) fn(x);
  }, key ? `${sel}:${key}` : '');
  const create = (source: Dome['source'], name: string) => {
    const dome: Dome = { id: newId('DM'), name, source, fov: 180, tilt: 0, turn: 0, spin: 0, mask: true, eye: [0, 1.6, 0] };
    update((dd) => void (dd.domes ??= []).push(dome));
    setSel(dome.id);
    domePreview.value = dome.id;
  };
  const panos = [...assetsOf('image'), ...assetsOf('video')];
  const models = assetsOf('model');
  return (
    <div class="sk-pane">
      <h3>Fulldome</h3>
      <p class="hint">Dome masters: fisheye pictures for planetarium domes, the front at the bottom. A dome’s projectors take their parts of a master through Mapping (warps and blends, MPCDI).</p>
      <div class="row sk-chips">
        <button class="small" onClick={() => create({ kind: 'sky', sky: p.s.id }, `${p.s.name} dome`)}>+ From this sky</button>
        {panos.length > 0 && <button class="small" onClick={() => create({ kind: 'panorama', asset: panos[0].id }, 'Panorama dome')}>+ From a 360° picture or video</button>}
        {models.length > 0 && <button class="small" onClick={() => create({ kind: 'model', asset: models[0].id }, 'Model dome')}>+ From a 3D scene</button>}
      </div>
      <div class="sk-list">
        {domes.map((x) => (
          <button key={x.id} class={`sk-item${x.id === sel ? ' on' : ''}`} onClick={() => {
            setSel(x.id);
            domePreview.value = x.id;
          }}>
            <span>{x.name}</span><span class="muted small">{x.source.kind}</span>
          </button>
        ))}
      </div>
      {d && (
        <div class="sk-step">
          <Field label="Name"><Text value={d.name} onChange={(v) => setDome((x) => void (x.name = v))} /></Field>
          {d.source.kind === 'sky' && <Field label="Sky"><Select value={d.source.sky} onChange={(v) => setDome((x) => void (x.source = { kind: 'sky', sky: v }))} options={(doc.value?.skies ?? []).map((x) => [x.id, x.name] as [string, string])} /></Field>}
          {d.source.kind === 'panorama' && <Field label="360° picture or video"><Select value={d.source.asset} onChange={(v) => setDome((x) => void (x.source = { kind: 'panorama', asset: v }))} options={panos.map((a) => [a.id, a.name] as [string, string])} /></Field>}
          {d.source.kind === 'model' && (
            <>
              <Field label="3D scene (glTF and others)"><Select value={d.source.asset} onChange={(v) => setDome((x) => void (x.source = { ...(x.source as { kind: 'model'; asset: string }), asset: v }))} options={models.map((a) => [a.id, a.name] as [string, string])} /></Field>
              <p class="hint">Seen from the scene’s camera (its animation flies through), or from here:</p>
              <div class="grid3">
                {[0, 1, 2].map((i) => <Field key={i} label={['x (m)', 'height (m)', 'z (m)'][i]}><Num value={(d.eye ?? [0, 1.6, 0])[i]} step={0.1} onChange={(v) => setDome((x) => {
                  const e = [...(x.eye ?? [0, 1.6, 0])] as [number, number, number];
                  e[i] = v;
                  x.eye = e;
                })} /></Field>)}
              </div>
            </>
          )}
          <div class="grid2">
            <Field label="Dome (°)"><Num value={d.fov} min={90} max={360} onChange={(v) => setDome((x) => void (x.fov = v))} /></Field>
            <Field label="Tilt (°)"><Num value={d.tilt} min={0} max={60} onChange={(v) => setDome((x) => void (x.tilt = v))} /></Field>
            <Field label="Turn (°)"><Num value={d.turn} min={-360} max={360} onChange={(v) => setDome((x) => void (x.turn = v))} /></Field>
            <Field label="Turns by itself (°/s)"><Num value={d.spin} min={-90} max={90} step={0.5} onChange={(v) => setDome((x) => void (x.spin = v))} /></Field>
          </div>
          <Check value={d.mask} onChange={(v) => setDome((x) => void (x.mask = v))} label="Black outside the circle" />
          <div class="row">
            <button class="small" onClick={() => (domePreview.value = domePreview.value === d.id ? '' : d.id)}>{domePreview.value === d.id ? 'Back to the sky' : 'Preview'}</button>
            <button class="small" onClick={() => {
              const sc = scene.value;
              if (!sc) return toast('Open a scene in Screens first', 'warn');
              const l = makeLayer('dome', 0, 0);
              const side = Math.min(sc.width, sc.height);
              Object.assign(l, { x: (sc.width - side) / 2, y: (sc.height - side) / 2, w: side, h: side, name: d.name });
              l.props.dome = d.id;
              update((dd) => void dd.scenes.find((x) => x.id === sc.id)?.layers.push(l));
              toast(`Added to the scene “${sc.name}”`);
            }}>Add to scene</button>
            <button class="small primary" onClick={() => setExporting(true)}>Export video…</button>
            <button class="small danger" onClick={() => {
              update((dd) => void (dd.domes = dd.domes?.filter((x) => x.id !== d.id)));
              if (domePreview.value === d.id) domePreview.value = '';
              setSel('');
            }}>Delete</button>
          </div>
        </div>
      )}
      {exporting && d && <ExportDome d={d} onClose={() => setExporting(false)} />}
    </div>
  );
}

function ExportDome(p: { d: Dome; onClose: () => void }) {
  const [kind, setKind] = useState<'webm' | 'mp4' | 'png' | 'pngs'>('webm');
  const [size, setSize] = useState(2048);
  const [fps, setFps] = useState(30);
  const [seconds, setSeconds] = useState(30);
  const [mbps, setMbps] = useState(40);
  const [busy, setBusy] = useState<number | null>(null);
  const [support, setSupport] = useState<{ webm: string | null; mp4: string | null; recorder: boolean } | null>(null);
  useEffect(() => {
    videoSupport(size, size).then(setSupport).catch(() => setSupport({ webm: null, mp4: null, recorder: true }));
  }, [size]);
  const base = p.d.name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'dome';
  const go = async () => {
    setBusy(0);
    const view = new DomeView(() => doc.value, (a) => (doc.value?.assets[a] ? assetUrl(doc.value.assets[a]) : null), (a) => (doc.value?.assets[a] ? imageOf(assetUrl(doc.value.assets[a])) : null));
    try {
      // The catalogue, landscape and models load first.
      const warm = new DomeFrames(view, p.d, holoRenderer, 64, fps, 1);
      for (let i = 0; i < 20; i++) {
        await warm.next();
        await new Promise((r) => setTimeout(r, 100));
      }
      if (kind === 'png') {
        const f = new DomeFrames(view, p.d, holoRenderer, size, fps, 1 / fps);
        const c = await f.next();
        const path = await saveFile(`${base}.png`, await canvasPng(c), [{ name: 'PNG', ext: ['png'] }], 'Export dome master');
        if (path) toast('Exported the dome master', 'ok');
      } else if (kind === 'pngs') {
        const f = new DomeFrames(view, p.d, holoRenderer, size, fps, seconds);
        const blob = await pngSequence(f, base, (x) => setBusy(x));
        const path = await saveFile(`${base}-frames.zip`, blob, [{ name: 'ZIP', ext: ['zip'] }], 'Export dome frames');
        if (path) toast('Exported the frames', 'ok');
      } else {
        const f = new DomeFrames(view, p.d, holoRenderer, size, fps, seconds);
        const codec = kind === 'webm' ? support?.webm : support?.mp4;
        const blob = codec ? await encodeVideo(f, kind, codec, mbps, null, (x) => setBusy(x)) : await recordVideo(f, mbps, (x) => setBusy(x));
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const path = await saveFile(`${base}.${ext}`, blob, [{ name: 'Video', ext: [ext] }], 'Export dome video');
        if (path) toast('Exported the dome video', 'ok');
      }
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      view.dispose();
      setBusy(null);
    }
  };
  return (
    <Modal title="Export dome master" onClose={() => busy === null && p.onClose()} actions={
      <>
        {busy !== null && <progress class="grow" value={busy} max={1} />}
        <button onClick={p.onClose} disabled={busy !== null}>Cancel</button>
        <button class="primary" disabled={busy !== null || (kind === 'mp4' && !!support && !support.mp4)} onClick={() => void go()}>Export…</button>
      </>
    }>
      <Field label="What"><Select value={kind} onChange={setKind} options={[['webm', 'Video (.webm)'], ['mp4', 'Video (.mp4)'], ['pngs', 'Numbered pictures (.zip of PNG)'], ['png', 'Picture of this moment (.png)']]} /></Field>
      <div class="grid2">
        <Field label="Size (pixels, square)"><Select value={String(size)} onChange={(v) => setSize(Number(v))} options={[['1024', '1K (1024)'], ['2048', '2K (2048)'], ['3072', '3K (3072)'], ['4096', '4K (4096)']]} /></Field>
        <Field label="Frames per second"><Num value={fps} min={10} max={60} onChange={(v) => setFps(Math.round(v))} /></Field>
        {kind !== 'png' && <Field label="Length (s)"><Num value={seconds} min={1} max={3600} onChange={setSeconds} /></Field>}
        {(kind === 'webm' || kind === 'mp4') && <Field label="Quality (Mbit/s)"><Num value={mbps} min={4} max={200} onChange={setMbps} /></Field>}
      </div>
      <p class="hint">A sky’s show and clock run at the export’s pace, a 3D scene’s animation too; a 360° video is sought frame by frame.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- visitors

function VisitorsWin(p: { s: Sky }) {
  const k = p.s.kiosk;
  const set = (patch: Partial<Sky['kiosk']>) => changeSky((x) => void (x.kiosk = { ...x.kiosk, ...patch }));
  return (
    <div class="sk-pane">
      <h3>Visitors</h3>
      <Check value={k.interactive} onChange={(v) => set({ interactive: v })} label="Drag to look round, pinch to zoom" />
      <Check value={k.info} onChange={(v) => set({ info: v })} label="Tap a star or planet to learn about it" />
      <Check value={k.buttons} onChange={(v) => set({ buttons: v })} label="Buttons: lines, names, planets, ground, daylight, time" />
      <Field label="Back to the start after (s; 0 never)"><Num value={k.resetAfter} min={0} max={36000} onChange={(v) => set({ resetAfter: v })} /></Field>
      <p class="hint">With no visitor for that long the sky goes back to its start view and time, and its show starts again if it plays by itself.</p>
    </div>
  );
}
