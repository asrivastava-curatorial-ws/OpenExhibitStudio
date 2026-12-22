// Masks from a camera (the Mapping workspace's Masks step). Objects: the projector lights the
// scene once, the camera finds what stands there, and the outlines become ordinary masks of the
// output. Live: a camera keeps watching, and the output lights only visitors or objects — or
// everything but them. Both need to know where the projector's pixels land in the camera picture:
// from the calibration, or measured here for one output (warp and blend stay as they are).

import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { LiveMask, Mask, Output } from '../../shared/model';
import { newId } from '../../shared/model';
import { effectiveInstallation } from '../../shared/installation';
import { api } from '../../shared/api';
import { Check, Empty, Field, Num, Range, Select, Tabs, Text, errorToast, toast } from '../../ui/kit';
import { cameraAt } from '../../engine/calib2';
import type { Grid, V2 } from '../../engine/calib';
import { objectOutlines, objectScore, packMaskMap, splitLevel, toRaster, type LightPicture, type ObjectMethod, type Outline } from '../../engine/maskshape';
import { LiveMaskSource } from '../../engine/livemask';
import { doc, siteProfile, update } from '../state';
import { listCameras, simSource, simWorld, snapshotSource, webcamSource, SIM_OBJECTS, type CameraDesc, type CameraSource } from './camera';
import { LightShot, Run, viewsOf, type Session } from './runner';

/** Where one output's pixels land in one camera's picture. */
interface Measure { cam: Float32Array; grid: Grid; w: number; h: number; camera: CameraDesc; at: string; calibration: boolean }

const measures = signal<Record<string, Measure>>({});
const tab = signal<'objects' | 'live'>('objects');
const outSel = signal('');
/** The empty scene as each output lights it (one-shot comparison). */
const empties = new Map<string, { light: LightPicture; camera: string }>();
/** Masks made here carry this id, so making them again replaces them and keeps drawn ones. */
const FROM_CAMERA = 'MC';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const recall = (k: string, d: string) => { try { return localStorage.getItem(`oex.calib.${k}`) ?? d; } catch { return d; } };
const remember = (k: string, v: string) => { try { localStorage.setItem(`oex.calib.${k}`, v); } catch { /* private mode */ } };

function fromCalibration(s: Session | null, id: string): Measure | null {
  const c = s?.captured.find((x) => x.id === id);
  if (!s || !c) return null;
  const v = viewsOf(c)[0], k = s.cameras?.[v.camera];
  if (!k) return null;
  return { cam: v.cam, grid: { cols: c.cols, rows: c.rows, res: c.res }, w: k.w, h: k.h, camera: k.desc, at: s.at, calibration: true };
}

export function MasksStep(p: { session: Session | null }) {
  const inst = effectiveInstallation(doc.value!, siteProfile.value);
  const outs = inst.outputs.filter((o) => o.source.type === 'screen' || o.source.type === 'surface');
  const o = outs.find((x) => x.id === outSel.value) ?? outs.find((x) => x.kind === 'projector') ?? outs[0];
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const m = o ? measures.value[o.id] ?? fromCalibration(p.session, o.id) : null;
  const [choice, setChoice] = useState(m?.camera.kind === 'snapshot' ? 'net' : m?.camera.id ?? recall('camera', ''));
  const [url, setUrl] = useState(m?.camera.url ?? recall('url', ''));
  const src = useRef<CameraSource | null>(null);
  const run = useRef<Run | null>(null);
  const [status, setStatus] = useState<{ text: string; frac: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    listCameras().then((l) => {
      setCams(l);
      setChoice((c) => (!c || (c !== 'sim' && c !== 'net' && !l.some((x) => x.id === c)) ? l[0]?.id ?? 'sim' : c));
    });
  }, []);
  useEffect(() => {
    if (!o || !choice || (choice === 'net' && !/^https?:\/\/[^/]+/.test(url))) return;
    const s = choice.startsWith('sim') ? simSource([o], () => run.current?.showing ?? shot.current?.showing ?? new Map(), 'sim')
      : choice === 'net' ? snapshotSource(url)
      : webcamSource(choice, cams.find((c) => c.id === choice)?.label ?? 'Camera');
    src.current = s;
    return () => { s.close(); if (src.current === s) src.current = null; };
  }, [choice, choice === 'net' ? url : '', o?.id, o?.resolution.join('x')]);
  const shot = useRef<LightShot | null>(null);

  if (!o) return <div class="proj-empty"><Empty>Add an output that shows a screen first (Arrange).</Empty></div>;
  const camera = m && sameCamera(m.camera, choice, url) ? m : null;
  const settle = () => (src.current?.kind === 'sim' ? 0 : Number(recall('settle', '350')));

  /** Runs `job` with the camera on fixed exposure and the outcome reported. */
  const busy = async (job: (c: CameraSource) => Promise<void>) => {
    const c = src.current;
    if (!c) return toast('Choose a camera first', 'warn');
    setProblems([]);
    try {
      if (c.kind !== 'sim') {
        setStatus({ text: 'Setting the camera on a white picture', frac: 0 });
        await api('/api/windows/command', { cmd: 'pattern', pattern: 'sl', target: o.id, sl: { kind: 'white' } });
        await sleep(1200);
        const note = await c.lock();
        if (note) setProblems([note]);
      }
      await job(c);
    } catch (e) {
      if (!run.current?.stopped && !shot.current?.stopped) errorToast(e);
    } finally {
      run.current = null;
      shot.current = null;
      setStatus(null);
      api('/api/windows/command', { cmd: 'pattern', pattern: null, target: '*' }).catch(() => {});
    }
  };
  const measure = async (c: CameraSource): Promise<Measure> => {
    const r = (run.current = new Run(c, [o], { settle: settle(), frames: 2, step: 8, colour: false }, (text, frac) => setStatus({ text, frac: frac * 0.9 })));
    const res = await r.capture();
    run.current = null;
    if (res.problems.length) setProblems((x) => [...x, ...res.problems]);
    const cap = res.captured[0];
    if (!cap) throw new Error(res.problems[0] ?? 'The camera does not see this output');
    const next: Measure = { cam: cap.cam, grid: { cols: cap.cols, rows: cap.rows, res: cap.res }, w: res.camera.w, h: res.camera.h, camera: c.desc, at: new Date().toISOString(), calibration: false };
    measures.value = { ...measures.value, [o.id]: next };
    return next;
  };
  const photograph = async (c: CameraSource) => {
    setStatus({ text: 'Picture in the projector’s light', frac: 0.95 });
    const s = (shot.current = new LightShot(c, o, settle(), c.kind === 'sim' ? 1 : 4));
    return s.take();
  };
  const stop = () => { if (run.current) run.current.stopped = true; if (shot.current) shot.current.stopped = true; };
  const setup = (
    <>
      <Tabs value={tab.value} onChange={(v) => (tab.value = v)} tabs={[['objects', 'Objects (once)'], ['live', 'Live']]} />
      <Field label="Output"><Select value={o.id} onChange={(v) => (outSel.value = v)} options={outs.map((x) => [x.id, x.name] as [string, string])} /></Field>
      <Field label="Camera">
        <Select value={choice} onChange={(v) => { setChoice(v); remember('camera', v); }} options={[...cams.map((c) => [c.id, c.label] as [string, string]), ['net', 'Network camera or phone app…'], ['sim', 'Simulator (no hardware)']]} />
      </Field>
      {choice === 'net' && <Field label="Picture address"><Text value={url} onChange={(v) => { setUrl(v.trim()); remember('url', v.trim()); }} mono placeholder="http://192.168.1.20:8080/shot.jpg" /></Field>}
    </>
  );
  const progress = (
    <>
      {status && <button class="danger big" onClick={stop}>■ Stop</button>}
      {status && <div class="proj-progress"><div style={{ width: `${Math.round(status.frac * 100)}%` }} /></div>}
      {status && <div class="small">{status.text}</div>}
      {problems.map((x, i) => <p key={i} class="hint warn">{x}</p>)}
    </>
  );
  const common = { o, setup, progress, working: !!status, camera, choice, busy, measure, photograph };
  return tab.value === 'objects' ? <Objects key={o.id} {...common} /> : <Live key={o.id} {...common} />;
}

const sameCamera = (d: CameraDesc, choice: string, url: string) => (d.kind === 'snapshot' ? choice === 'net' && d.url === url : d.kind === 'sim' ? choice === 'sim' && d.id === 'sim' : d.id === choice);

interface Common {
  o: Output;
  setup: preact.ComponentChildren;
  progress: preact.ComponentChildren;
  working: boolean;
  camera: Measure | null;
  choice: string;
  busy: (job: (c: CameraSource) => Promise<void>) => Promise<void>;
  measure: (c: CameraSource) => Promise<Measure>;
  photograph: (c: CameraSource) => Promise<{ light: LightPicture; picture: string }>;
}

// ---------------------------------------------------------------- objects, once

function Objects(p: Common) {
  const { o } = p;
  const [method, setMethod] = useState<ObjectMethod>('compare');
  const [, setEmptyAt] = useState(0);
  const [found, setFound] = useState<{ m: Measure; light: LightPicture; picture: string } | null>(null);
  const [auto, setAuto] = useState(true);
  const [level, setLevel] = useState(0.3);
  const [growBy, setGrow] = useState(0.002);
  const [smallest, setSmallest] = useState(0.0015);
  const [holes, setHoles] = useState(true);
  const [feather, setFeather] = useState(0.002);
  const [side, setSide] = useState<'objects' | 'around'>('objects');
  const empty = empties.get(o.id);
  const emptyOk = !!empty && empty.camera === p.choice;

  const takeEmpty = () => p.busy(async (c) => {
    if (c.kind === 'sim') simWorld.objects = { ...SIM_OBJECTS, outlines: [] };
    const { light } = await p.photograph(c);
    empties.set(o.id, { light, camera: p.choice });
    setEmptyAt(Date.now());
    toast('Now put the objects in place, without moving the camera or the projector.', 'ok', 6000);
  });
  const find = () => p.busy(async (c) => {
    if (c.kind === 'sim') simWorld.objects = SIM_OBJECTS;
    // Measured with the objects in place: the stripes fall on the objects themselves, so the masks
    // fit them even far in front of the background.
    const m = await p.measure(c);
    const { light, picture } = await p.photograph(c);
    setFound({ m, light, picture });
    setAuto(true);
  });

  const score = useMemo(() => {
    if (!found) return null;
    try {
      return toRaster(objectScore(found.light, empty?.light ?? null, method), found.light.w, found.light.h, found.m.cam, found.m.grid, 640);
    } catch {
      return null;
    }
  }, [found, method, empty]);
  const suggested = useMemo(() => (score ? splitLevel(score.v) : 0.3), [score]);
  const threshold = auto ? suggested : level;
  const shapes = useMemo(() => (score ? objectOutlines(score, { threshold, grow: growBy, smallest, fill: holes ? smallest : 1 }) : []), [score, threshold, growBy, smallest, holes]);
  const objects = shapes.filter((s) => !s.hole);
  const covered = shapes.reduce((s, x) => s + Math.abs(polyArea(x.points)) * (x.hole ? -1 : 1), 0);

  const use = async () => {
    const made: Mask[] = side === 'objects'
      ? shapes.map((s) => ({ id: newId(FROM_CAMERA), points: s.points, feather, invert: !s.hole }))
      : objects.map((s) => ({ id: newId(FROM_CAMERA), points: s.points, feather, invert: false }));
    await setMasks(o, [...o.masks.filter((x) => !x.id.startsWith(FROM_CAMERA)), ...made]);
    const onSite = !!siteProfile.value.outputs?.[o.id]?.masks;
    toast((side === 'objects' ? `${o.name} now lights only ${objects.length} object${objects.length === 1 ? '' : 's'}.` : `${o.name} leaves ${objects.length} object${objects.length === 1 ? '' : 's'} dark.`) + (onSite ? '' : ' Save the exhibit to keep it.'), 'ok', 6000);
  };
  const mine = o.masks.filter((x) => x.id.startsWith(FROM_CAMERA));

  return (
    <div class="proj-3col">
      <aside class="proj-side scroll">
        {p.setup}
        <Field label="Find objects by">
          <Select value={method} onChange={setMethod} options={[['compare', 'Comparing with the empty scene'], ['bright', 'Brightness: lighter than the background'], ['dark', 'Brightness: darker than the background']]} />
        </Field>
        {method === 'compare' && (
          <>
            <button class="big" disabled={p.working} onClick={takeEmpty}>1 · {emptyOk ? 'Empty scene taken ✓' : 'Take the empty scene'}</button>
            <p class="hint">Clear the objects away first. The camera must not move until the objects are found.</p>
          </>
        )}
        <button class="primary big" disabled={p.working || (method === 'compare' && !emptyOk)} onClick={find}>{method === 'compare' ? '2 · ' : ''}Find the objects</button>
        <p class="hint">With the objects in place and the room dark: the projector shows stripes, then white, while the camera watches. Works for models, dioramas, plates, paintings and sculptures that stay where they are.</p>
        {p.progress}
      </aside>
      <main class="proj-center">
        {found && score ? <ObjectView found={found} shapes={shapes} side={side} /> : <div class="proj-empty"><Empty>{found && method === 'compare' ? 'Take the empty scene with this camera to compare with.' : 'The camera’s picture with the outlines appears here.'}</Empty></div>}
      </main>
      <aside class="proj-side right scroll">
        <h3>Outlines</h3>
        {!score && <Empty>Nothing found yet.</Empty>}
        {score && (
          <>
            <div class="small muted mask-count">{objects.length} object{objects.length === 1 ? '' : 's'} · {(covered * 100).toFixed(1)} % of the projector's picture</div>
            <Check value={auto} onChange={(v) => { setAuto(v); if (!v) setLevel(suggested); }} label="Set the level automatically" />
            <Field label="Level" hint="Higher: only what differs most. Lower: more counts as an object"><Range value={threshold} min={0.02} max={0.95} step={0.01} onChange={(v) => { setAuto(false); setLevel(v); }} /></Field>
            <Field label="Grow" hint="Positive: a little light past the edges. Negative: keeps light inside them"><Range value={growBy} min={-0.02} max={0.03} step={0.001} onChange={setGrow} /></Field>
            <Field label="Smallest object (% of the picture)"><Num value={smallest * 100} min={0.01} max={10} step={0.05} onChange={(v) => setSmallest(v / 100)} /></Field>
            <Check value={holes} onChange={setHoles} label="Keep openings dark (handles, rings)" />
            <Field label="Soft edge"><Range value={feather} min={0} max={0.03} step={0.001} onChange={setFeather} /></Field>
            <Field label="Light"><Select value={side} onChange={setSide} options={[['objects', 'Only the objects'], ['around', 'Everything but the objects']]} /></Field>
            <button class="primary big" disabled={!objects.length} onClick={() => use().catch(errorToast)}>Use as masks</button>
            <p class="hint">They become ordinary masks of {o.name}: fine-adjust or delete them in Check & export. Masks you drew stay; masks found before are replaced.</p>
          </>
        )}
        {mine.length > 0 && <button class="ghost" onClick={() => setMasks(o, o.masks.filter((x) => !x.id.startsWith(FROM_CAMERA))).catch(errorToast)}>Remove the {mine.length} mask{mine.length === 1 ? '' : 's'} found before</button>}
      </aside>
    </div>
  );
}

function polyArea(p: V2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}

/** Where this site keeps its own masks for the output they are changed there, else in the exhibit. */
async function setMasks(o: Output, masks: Mask[]) {
  if (siteProfile.value.outputs?.[o.id]?.masks) await api('/api/site/output', { id: o.id, patch: { masks } });
  else {
    update((x) => { const t = x.installation.outputs.find((y) => y.id === o.id); if (t) t.masks = masks; });
    // On the projector at once (as with Try it), so they can be judged on the objects.
    await api('/api/session/load', { doc: doc.value, keep: true });
  }
}

function ObjectView(p: { found: { m: Measure; light: LightPicture; picture: string }; shapes: Outline[]; side: 'objects' | 'around' }) {
  const { m, light, picture } = p.found;
  const path = (pts: V2[]) => pts.map(([x, y]) => cameraAt(m.cam, m.grid, [x * m.grid.res[0], y * m.grid.res[1]])).filter(Boolean).map((q) => `${q![0].toFixed(1)},${q![1].toFixed(1)}`).join(' ');
  return (
    <div class="proj-cam">
      <svg viewBox={`0 0 ${light.w} ${light.h}`} class="proj-area">
        <image href={picture} width={light.w} height={light.h} />
        {p.shapes.map((s, i) => <polygon key={i} class={`mask-shape${s.hole || p.side === 'around' ? ' dark' : ''}`} points={path(s.points)} />)}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- live

const DEFAULTS: LiveMask = { on: false, camera: '', cameraLabel: '', detect: 'people', light: 'found', threshold: 0.5, grow: 0.01, feather: 0.008, smallest: 0.004, hold: 250, learn: 30, shift: [0, 0], floor: 0, lost: 'all' };
const LEVELS: Record<LiveMask['detect'], number> = { people: 0.5, new: 0.12, bright: 0.5, dark: 0.25 };

function Live(p: Common) {
  const { o } = p;
  const saved = o.liveMask;
  const [s, setS] = useState<LiveMask>(() => ({ ...DEFAULTS, ...(saved ?? {}) }));
  const cur = useRef(s);
  cur.current = s;
  const later = useRef(0);
  const source = useRef<LiveMaskSource | null>(null);
  const [state, setState] = useState('starting');
  const canvas = useRef<HTMLCanvasElement>(null);
  const label = useRef('');

  const send = (next: LiveMask) => api('/api/site/output', { id: o.id, patch: { liveMask: next } });
  const change = (patch: Partial<LiveMask>) => {
    const next = { ...cur.current, ...patch };
    cur.current = next;
    setS(next);
    if (source.current) source.current.s = { ...next, camera: p.choice };
    clearTimeout(later.current);
    // What plays follows the sliders.
    if (next.on) later.current = window.setTimeout(() => send(cur.current).catch(errorToast), 250);
  };
  useEffect(() => () => { if (later.current) clearTimeout(later.current); }, []);

  const net = p.choice === 'net';
  useEffect(() => {
    if (net || !p.choice) return;
    let dead = false, raf = 0;
    listCameras().then((l) => { label.current = l.find((c) => c.id === p.choice)?.label ?? ''; });
    const src = (source.current = new LiveMaskSource({ ...cur.current, camera: p.choice }));
    let shown = '';
    const loop = () => {
      if (dead) return;
      raf = requestAnimationFrame(loop);
      src.tick();
      if (src.state !== shown) { shown = src.state; setState(src.state === 'lost' ? src.error : src.state); }
      if (src.state === 'ok' && canvas.current) paint(canvas.current, src, cur.current.light, p.camera);
    };
    raf = requestAnimationFrame(loop);
    return () => { dead = true; cancelAnimationFrame(raf); src.dispose(); if (source.current === src) source.current = null; };
  }, [p.choice, s.ref, p.camera]);

  const start = async () => {
    const m = p.camera;
    if (!m) return;
    const next: LiveMask = { ...cur.current, on: true, camera: p.choice, cameraLabel: label.current, map: packMaskMap(m.cam, m.grid, m.w, m.h) };
    await send(next);
    cur.current = next;
    setS(next);
    toast(`${o.name} now follows the camera.`, 'ok', 5000);
  };
  const off = async () => {
    const next = { ...cur.current, on: false };
    clearTimeout(later.current);
    await send(next);
    cur.current = next;
    setS(next);
  };
  const takeEmpty = () => {
    try {
      change({ ref: source.current!.emptyScene() });
      toast('This is now the empty scene.', 'ok');
    } catch (e) { errorToast(e); }
  };
  const newer = s.on && p.camera && s.map && packMaskMap(p.camera.cam, p.camera.grid, p.camera.w, p.camera.h).uv !== s.map.uv;
  const found = s.light === 'found';

  return (
    <div class="proj-3col">
      <aside class="proj-side scroll">
        {p.setup}
        {net && <p class="hint warn">A live mask needs a camera connected to the output's computer (USB or a capture card): still pictures over the network are too slow.</p>}
        <h3>Where the light lands</h3>
        {p.camera
          ? <p class="small">✓ {p.camera.calibration ? 'From the calibration' : 'Measured here'}, {new Date(p.camera.at).toLocaleString()}</p>
          : <p class="hint">Not measured with this camera yet. Put a board or screen where visitors will stand, so the mask fits them there.</p>}
        <button disabled={p.working || net} class={p.camera ? '' : 'primary'} onClick={() => p.busy(async (c) => { if (c.kind === 'sim') simWorld.objects = null; await p.measure(c); toast('Measured. Check the preview, then start.', 'ok'); })}>{p.camera ? 'Measure again' : 'Measure this output'}</button>
        <p class="hint">Mount the camera as close to the projector's lens as you can: then the mask fits people at any distance. Farther apart, it fits only at the distance measured.</p>
        {p.progress}
        {s.on
          ? <button class="danger big" onClick={() => off().catch(errorToast)}>■ Stop the live mask</button>
          : <button class="primary big" disabled={!p.camera || net} onClick={() => start().catch(errorToast)}>▶ Start on {o.name}</button>}
        {newer && <button onClick={() => start().catch(errorToast)}>Use the new measurement</button>}
      </aside>
      <main class="proj-center">
        <div class="proj-cam"><canvas ref={canvas} class="proj-cam-video mask-live" /></div>
        {state !== 'ok' && !net && <div class="mask-state small muted">{state === 'starting' ? (s.detect === 'people' ? 'Starting the camera and the person model…' : 'Starting the camera…') : state}</div>}
      </main>
      <aside class="proj-side right scroll">
        <Field label="Look for">
          <Select value={s.detect} onChange={(detect) => change({ detect, threshold: LEVELS[detect] })} options={[['people', 'People'], ['new', 'Anything new (against the empty scene)'], ['bright', 'Bright things (infrared lamp on visitors)'], ['dark', 'Dark things (in front of a lit background)']]} />
        </Field>
        {s.detect === 'people' && <p class="hint">Works with an ordinary webcam and some room light. The model is made for one or two people within a few metres.</p>}
        {s.detect !== 'people' && <p class="hint">Use a camera that does not see the projection — an infrared camera, or a webcam with its infrared filter removed and a visible-light filter added — with an infrared lamp. To an ordinary camera the moving picture itself looks new and bright.</p>}
        {s.detect === 'new' && (
          <>
            <button onClick={takeEmpty} disabled={state !== 'ok'}>{s.ref ? 'Take the empty scene again ✓' : 'Take the empty scene'}</button>
            <Field label="Learn slow changes over (seconds)" hint="Daylight and small changes become part of the empty scene where nobody stands; 0 = never"><Num value={s.learn} min={0} max={3600} step={5} onChange={(learn) => change({ learn })} /></Field>
          </>
        )}
        <Field label="Light">
          <Select value={s.light} onChange={(light) => change({ light })} options={[['found', 'Only them (background dark)'], ['rest', 'Everything but them (no light on faces)']]} />
        </Field>
        <Field label={s.detect === 'people' ? 'How sure' : s.detect === 'new' ? 'How different' : 'Level'}><Range value={s.threshold} min={0.02} max={0.95} step={0.01} onChange={(threshold) => change({ threshold })} /></Field>
        <Field label="Grow" hint="A margin hides the camera's delay when people move"><Range value={s.grow} min={-0.02} max={0.06} step={0.002} onChange={(grow) => change({ grow })} /></Field>
        <Field label="Soft edge"><Range value={s.feather} min={0} max={0.04} step={0.002} onChange={(feather) => change({ feather })} /></Field>
        <Field label="Smallest thing (% of the camera picture)"><Num value={s.smallest * 100} min={0} max={20} step={0.1} onChange={(v) => change({ smallest: v / 100 })} /></Field>
        <Field label="Fade out after leaving (ms)"><Num value={s.hold} min={0} max={5000} step={50} onChange={(hold) => change({ hold })} /></Field>
        <Field label={found ? 'Light left on the background' : 'Light left on them'}><Range value={s.floor} min={0} max={1} step={0.02} onChange={(floor) => change({ floor })} /></Field>
        <Field label="Move the mask (% right, down)" hint="For people nearer or farther than where it was measured">
          <div class="row"><Num value={s.shift[0] * 100} min={-30} max={30} step={0.5} onChange={(v) => change({ shift: [v / 100, s.shift[1]] })} /><Num value={s.shift[1] * 100} min={-30} max={30} step={0.5} onChange={(v) => change({ shift: [s.shift[0], v / 100] })} /></div>
        </Field>
        <Field label="If the camera fails"><Select value={s.lost} onChange={(lost) => change({ lost })} options={[['all', 'Show the whole picture'], ['none', 'Show nothing']]} /></Field>
        <p class="hint">Kept on this site with {o.name}, and works together with its other masks. The camera pictures stay in memory only: nothing is recorded{s.ref ? ' except the picture of the empty scene' : ''}.</p>
      </aside>
    </div>
  );
}

/** The camera's picture with what stays dark dimmed, and the projector's edge. */
function paint(c: HTMLCanvasElement, src: LiveMaskSource, light: LiveMask['light'], m: Measure | null) {
  const { w, h, out } = src.detector;
  if (c.width !== w * 2 || c.height !== h * 2) { c.width = w * 2; c.height = h * 2; }
  const g = c.getContext('2d')!;
  g.drawImage(src.video ?? src.canvas, 0, 0, c.width, c.height);
  const shade = (shadeCanvas ??= document.createElement('canvas'));
  shade.width = w;
  shade.height = h;
  const sg = shade.getContext('2d')!, img = sg.createImageData(w, h);
  for (let i = 0; i < out.length; i++) {
    const lit = light === 'found' ? out[i] : 1 - out[i];
    img.data[i * 4 + 1] = 8; img.data[i * 4 + 2] = 24;
    img.data[i * 4 + 3] = (1 - lit) * 205;
  }
  sg.putImageData(img, 0, 0);
  g.drawImage(shade, 0, 0, c.width, c.height);
  if (!m) return;
  g.strokeStyle = '#f0883e';
  g.lineWidth = 1.5;
  g.beginPath();
  const [rw, rh] = m.grid.res, N = 24;
  let on = false;
  for (let i = 0; i <= 4 * N; i++) {
    const e = Math.floor(i / N) % 4, t = (i % N) / N;
    const q = cameraAt(m.cam, m.grid, inset(e === 0 ? [t, 0] : e === 1 ? [1, t] : e === 2 ? [1 - t, 1] : [0, 1 - t], rw, rh));
    if (!q) { on = false; continue; }
    const x = (q[0] / m.w) * c.width, y = (q[1] / m.h) * c.height;
    if (on) g.lineTo(x, y); else g.moveTo(x, y);
    on = true;
  }
  g.stroke();
}
let shadeCanvas: HTMLCanvasElement | null = null;
const inset = ([x, y]: number[], w: number, h: number): V2 => [(0.01 + 0.98 * x) * w, (0.01 + 0.98 * y) * h];
