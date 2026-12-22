// Mapping: everything between the content and the projectors, in one place and in order —
// arrange the outputs, measure them with a camera, lay the content on the screen (flat, curved,
// dome or ring), blend the overlaps and match brightness and colour, map objects with slices,
// then check, fine-adjust and export. (A cleanroom reinterpretation of a media server's advanced
// output together with camera-based projector calibration, in this app's own look.)

import '../../styles/projection.css';
import { signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Output } from '../../shared/model';
import { effectiveInstallation } from '../../shared/installation';
import { api, dialog } from '../../shared/api';
import { OutlineArea, solvePose, type ContentArea, type V2, type V3, type PoseResult } from '../../engine/calib';
import { mul3 } from '../../engine/calib2';
import { Field, Num, Select, Text, Section, Empty, Check, Range, Tabs, Modal, confirmBox, errorToast, toast } from '../../ui/kit';
import { doc, update, siteProfile, helloInfo, project } from '../state';
import { InstallationWorkspace, DisplaysView, setInst } from '../installation';
import { Stage3D } from '../stage3d';
import { SlicesStep } from '../mapping';
import { DmxStep } from '../dmx';
import { MasksStep } from './masks';
import { listCameras, webcamSource, snapshotSource, simSource, openSource, SIM_CAMERAS, type CameraSource, type CameraDesc } from './camera';
import { Run, Checker, realign, applySession, defaultArea, saveSession, loadSession, DEFAULT_OPTIONS, PALETTE, MOVED_PX, type Session, type RunSettings, type CheckResult } from './runner';

type Step = 'arrange' | 'calibrate' | 'content' | 'blend' | 'slices' | 'masks' | 'dmx' | 'check';
export const step = signal<Step>('arrange');
export const session = signal<Session | null>(null);
let sessionFor = '';
/** Calibrate with a camera, or aim projectors at 3D objects by picking points. */
const calibMode = signal<'camera' | 'pick'>('camera');
/** Picked pairs per output (3D point on the model ↔ the same spot on the projector's picture). */
const pickPairs = signal<Record<string, { world: V3; px: V2 }[]>>({});

function ModeTabs() {
  return <Tabs value={calibMode.value} onChange={(v) => (calibMode.value = v)} tabs={[['camera', 'Camera'], ['pick', 'Pick points (3D objects)']]} />;
}

const STEPS: [Step, string, string][] = [
  ['arrange', 'Arrange', 'Computers, outputs and which part of the picture each one shows'],
  ['calibrate', 'Calibrate', 'A camera measures where every projector’s pixels land'],
  ['content', 'Content', 'Where the picture lies on the screen: flat, curved, dome or ring'],
  ['blend', 'Blend & colour', 'Soft overlaps, black level, matching brightness and colour'],
  ['slices', 'Slices', 'Map objects: pieces of the picture placed one by one'],
  ['masks', 'Masks', 'Light only objects or visitors: outlines or a live mask from a camera'],
  ['dmx', 'DMX lights', 'LED strips, matrices and lights that take their colours from the picture (Art-Net, sACN)'],
  ['check', 'Check & export', 'Fine adjustment, masks, test patterns, export'],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const remember = (k: string, v: string) => { try { localStorage.setItem(`oex.calib.${k}`, v); } catch { /* private mode */ } };
const recall = (k: string, d: string) => { try { return localStorage.getItem(`oex.calib.${k}`) ?? d; } catch { return d; } };

export function ProjectionWorkspace() {
  const key = project.value?.dir ?? '';
  useEffect(() => {
    if (sessionFor === key) return;
    sessionFor = key;
    session.value = null;
    api('/api/calib/session').then((j) => { if (sessionFor === key) session.value = loadSession(j); }).catch(() => {});
  }, [key]);
  return (
    <div class="proj-ws">
      <StepBar />
      <div class="proj-body">
        {step.value === 'arrange' && <InstallationWorkspace />}
        {step.value === 'calibrate' && <CalibrateStep />}
        {step.value === 'content' && <ContentStep />}
        {step.value === 'blend' && <BlendStep />}
        {step.value === 'slices' && <SlicesStep />}
        {step.value === 'masks' && <MasksStep session={session.value} />}
        {step.value === 'dmx' && <DmxStep />}
        {step.value === 'check' && <CheckStep />}
      </div>
    </div>
  );
}

function StepBar() {
  const inst = effectiveInstallation(doc.value!, siteProfile.value);
  const calibrated = inst.outputs.filter((o) => o.calib?.v).length;
  const pattern = (v: string) => {
    const msg = v === 'content' ? { cmd: 'pattern', scope: 'content', pattern: 'grid', target: '*' } : { cmd: 'pattern', scope: 'raster', pattern: v === 'off' ? null : v, target: '*' };
    api('/api/windows/command', msg).catch(errorToast);
  };
  return (
    <div class="proj-steps">
      {STEPS.map(([id, label, hint], i) => (
        <button key={id} class={`proj-step${step.value === id ? ' on' : ''}`} title={hint} onClick={() => (step.value = id)}>
          <span class="n">{i + 1}</span>{label}
          {id === 'calibrate' && calibrated > 0 && <span class="pill green" title="Outputs playing a camera calibration">{calibrated}</span>}
        </button>
      ))}
      <span class="spacer" />
      <span class="small muted">Test pattern</span>
      <Select value="" onChange={pattern} options={[['', '—'], ['content', 'Content grid (alignment)'], ['grid', 'Output grid'], ['checker', 'Checker'], ['bars', 'Colour bars'], ['white', 'White'], ['black', 'Black (black level)'], ['id', 'Names'], ['off', 'Off']]} />
      <button class="ghost" onClick={() => api('/api/windows/command', { cmd: 'identify', seconds: 6 }).catch(errorToast)}>Identify</button>
      {helloInfo.value.desktop && <button class="ghost" onClick={() => api('/api/windows/show', { on: !helloInfo.value.displays }).catch(errorToast)}>{helloInfo.value.displays ? '■ Close displays' : '🖵 Show on displays'}</button>}
    </div>
  );
}

// ---------------------------------------------------------------- 2. calibrate

function CalibrateStep() {
  return calibMode.value === 'pick' ? <PickStep /> : <CameraStep />;
}

function CameraStep() {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const candidates = inst.outputs.filter((o) => o.source.type === 'screen');
  const [picked, setPicked] = useState<string[]>(() => {
    const pj = candidates.filter((o) => o.kind === 'projector');
    return (pj.length ? pj : candidates).map((o) => o.id);
  });
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const [camChoice, setCamChoice] = useState(recall('camera', ''));
  // More cameras for screens one camera cannot see whole: their pictures are stitched together.
  const [extra, setExtra] = useState<string[]>(() => { try { return JSON.parse(recall('extra', '[]')); } catch { return []; } });
  const [url, setUrl] = useState(recall('url', ''));
  const [settings, setSettings] = useState<RunSettings>(() => ({ settle: Number(recall('settle', '350')), frames: 2, step: 16, colour: true }));
  const [status, setStatus] = useState<{ text: string; frac: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [view, setView] = useState<'camera' | 'result'>(session.value ? 'result' : 'camera');
  const run = useRef<Run | null>(null);
  const srcs = useRef<CameraSource[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const outs = candidates.filter((o) => picked.includes(o.id));
  const choices = [camChoice, ...extra].filter(Boolean);

  useEffect(() => {
    listCameras().then((l) => {
      setCams(l);
      // Only when nothing usable is chosen yet (the list arrives after a choice may have been made).
      setCamChoice((cur) => (!cur || (!cur.startsWith('sim') && cur !== 'net' && !l.some((c) => c.id === cur)) ? l[0]?.id ?? 'sim' : cur));
    });
  }, []);
  const simKey = choices.some((c) => c.startsWith('sim')) ? outs.map((o) => `${o.id}:${o.resolution.join('x')}`).join() : '';
  useEffect(() => {
    if (!camChoice || (choices.includes('net') && !/^https?:\/\/[^/]+/.test(url))) return;
    remember('camera', camChoice);
    remember('extra', JSON.stringify(extra));
    const open = (c: string) => c.startsWith('sim') ? simSource(outs, () => run.current?.showing ?? new Map(), c)
      : c === 'net' ? snapshotSource(url)
      : webcamSource(c, cams.find((x) => x.id === c)?.label ?? 'Camera');
    const list = choices.map(open);
    srcs.current = list;
    box.current?.replaceChildren(...list.map((x) => x.view));
    return () => { list.forEach((x) => x.close()); if (srcs.current === list) srcs.current = []; };
  }, [choices.join('|'), choices.includes('net') ? url : '', simKey]);

  const set = (patch: Partial<RunSettings>) => setSettings({ ...settings, ...patch });
  const camOptions: [string, string][] = [...cams.map((c) => [c.id, c.label] as [string, string]), ['net', 'Network camera or phone app…'], ...SIM_CAMERAS];
  const start = async () => {
    const list = srcs.current;
    if (!list.length || !outs.length) return;
    setProblems([]);
    setNote('');
    setView('camera');
    const sim = list.every((x) => x.kind === 'sim');
    const prev = session.value;
    // Measuring again with the same cameras keeps the stitched picture where it was.
    const sameCams = !!prev?.cameras && prev.cameras.length === list.length && prev.cameras.every((c, i) => c.desc.id === list[i].desc.id);
    const prevH0 = sameCams ? prev!.cameras![0].H : null;
    const offset = prevH0 && list.length > 1 ? (prev!.offset ?? [prevH0[2], prevH0[5]]) as V2 : undefined;
    // The first camera moved since (its new position was taken as the reference): measure into the old picture.
    const frame = prevH0 ? mul3(prevH0, [1, 0, -(offset?.[0] ?? 0), 0, 1, -(offset?.[1] ?? 0), 0, 0, 1]) : undefined;
    const r = new Run(list, outs, { ...settings, settle: sim ? 0 : settings.settle, offset, frame, frameSize: prev ? [prev.camera.w, prev.camera.h] : undefined }, (text, frac) => setStatus({ text, frac }));
    run.current = r;
    try {
      if (!sim) {
        // Let automatic exposure settle on white, then keep it.
        setStatus({ text: 'Setting the camera on a white picture', frac: 0 });
        await api('/api/windows/command', { cmd: 'pattern', pattern: 'sl', target: '*', sl: { kind: 'white' } });
        await sleep(1500);
        const notes = await Promise.all(list.map((x) => x.lock()));
        setNote(notes.filter(Boolean).join(' '));
      }
      const res = await r.capture();
      const sameCamera = prev?.area && (prev.cameras ? sameCams : prev.camera.w === res.camera.w && prev.camera.h === res.camera.h);
      const screen = prev?.screen || (outs[0].source.type === 'screen' ? outs[0].source.screen : '') || d.screens[0]?.id || '';
      const s: Session = { ...res, area: sameCamera ? prev!.area : defaultArea('outline', res.captured, res.camera), screen, options: prev?.options ?? DEFAULT_OPTIONS, at: new Date().toISOString() };
      session.value = s;
      setProblems(res.problems);
      setView('result');
      await saveSession(s);
      toast(sameCamera ? 'Measured again. Apply it with the same content area (right), or adjust the area.' : 'Measured. Next: the content area.', 'ok', 6000);
    } catch (e) {
      if (!r.stopped) errorToast(e);
    } finally {
      run.current = null;
      setStatus(null);
    }
  };
  const applySame = async () => {
    try {
      const w = await applySession(session.value!, inst.outputs, d.screens);
      resetWarps(session.value!.captured.map((c) => c.id));
      w.forEach((x) => toast(x, 'warn', 7000));
      toast('Applied with the same content area.', 'ok');
    } catch (e) { errorToast(e); }
  };
  const s = session.value;
  return (
    <div class="proj-3col">
      <aside class="proj-side scroll">
        <ModeTabs />
        <h3 style={{ marginTop: '10px' }}>Camera{extra.length ? 's' : ''}</h3>
        <Select value={camChoice} onChange={setCamChoice} options={camOptions} />
        {extra.map((c, i) => (
          <div key={i} class="row" style={{ marginTop: '4px' }}>
            <span class="grow"><Select value={c} onChange={(v) => setExtra(extra.map((x, k) => (k === i ? v : x)))} options={camOptions} /></span>
            <button class="small ghost" title="Leave this camera out" onClick={() => setExtra(extra.filter((_, k) => k !== i))}>✕</button>
          </div>
        ))}
        {extra.length < 3 && <button class="small ghost" style={{ marginTop: '4px' }} title="For screens one camera cannot see whole (wide walls, rings, domes): each camera sees part, and neighbours share at least one projector" onClick={() => setExtra([...extra, camOptions.find(([id]) => !choices.includes(id))?.[0] ?? 'sim'])}>＋ Add a camera</button>}
        {choices.includes('net') && (
          <Field label="Picture address" hint="A camera or phone app that serves a still picture (JPEG) at an address on the museum network">
            <Text value={url} onChange={(v) => { setUrl(v.trim()); remember('url', v.trim()); }} mono placeholder="http://192.168.1.20:8080/shot.jpg" />
          </Field>
        )}
        <p class="hint">Place the camera where visitors stand (for a dome or ring: at the sweet spot, looking up, with a fisheye lens) so it sees every projector’s whole picture. Fix zoom and focus, and darken the room.{extra.length ? ' With several cameras, each projector should be seen whole by at least one camera, and neighbouring cameras must share a projector: their pictures are joined through it.' : ''}</p>
        <h3>Outputs to measure</h3>
        {!candidates.length && <Empty>No output shows a screen yet (Arrange).</Empty>}
        {candidates.map((o) => (
          <label key={o.id} class="row small proj-check">
            <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, o.id] : picked.filter((x) => x !== o.id))} />
            <span class="grow">{o.name}</span>
            <span class="muted">{inst.nodes.find((n) => n.id === o.node)?.name ?? o.node} · {o.resolution[0]}×{o.resolution[1]}</span>
          </label>
        ))}
        <Section title="Settings">
          <Field label="Wait before each picture (ms)" hint="Time the projectors and the camera need to show a new picture; raise it if stripes come out blurred">
            <Num value={settings.settle} min={0} max={3000} step={50} onChange={(v) => { set({ settle: v }); remember('settle', String(v)); }} />
          </Field>
          <Field label="Pictures per pattern" hint="Averaging pictures removes camera noise"><Num value={settings.frames} min={1} max={6} onChange={(v) => set({ frames: Math.round(v) })} /></Field>
          <Field label="Measured points every">
            <Select value={String(settings.step)} onChange={(v) => set({ step: Number(v) })} options={[['8', '8 pixels (fine)'], ['16', '16 pixels'], ['32', '32 pixels (quick)']]} />
          </Field>
          <Check value={settings.colour} onChange={(v) => set({ colour: v })} label="Measure colours too (for colour matching)" />
        </Section>
        {status
          ? <button class="danger big" onClick={() => run.current && (run.current.stopped = true)}>■ Stop</button>
          : <button class="primary big" disabled={!outs.length} onClick={start}>▶ Measure {outs.length} output{outs.length === 1 ? '' : 's'}</button>}
        {status && <div class="proj-progress"><div style={{ width: `${Math.round(status.frac * 100)}%` }} /></div>}
        {status && <div class="small">{status.text}</div>}
        {note && <p class="hint warn">{note}</p>}
      </aside>
      <main class="proj-center">
        <div class="proj-tabs">
          <button class={view === 'camera' ? 'on' : ''} onClick={() => setView('camera')}>Camera</button>
          <button class={view === 'result' ? 'on' : ''} disabled={!s} onClick={() => setView('result')}>Measured</button>
        </div>
        <div class={`proj-cam${choices.length > 1 ? ' multi' : ''}`} ref={box} style={{ display: view === 'camera' ? '' : 'none' }} />
        {view === 'result' && s && (
          <div class="proj-cam">
            <svg viewBox={`0 0 ${s.camera.w} ${s.camera.h}`} class="proj-area">
              <image href={s.snapshot} width={s.camera.w} height={s.camera.h} />
              <image href={s.coverage} width={s.camera.w} height={s.camera.h} opacity={0.75} />
            </svg>
          </div>
        )}
      </main>
      <aside class="proj-side right scroll">
        <h3>Measured</h3>
        {!s && <Empty>Nothing measured yet. Every chosen output shows stripes in turn; the camera works out where each of its pixels lands.</Empty>}
        {s && (
          <>
            <div class="small muted">{new Date(s.at).toLocaleString()} · {s.camera.label} · {s.camera.w}×{s.camera.h}</div>
            {s.captured.map((c, i) => {
              const seen = c.cam.filter((x, k) => k % 2 === 0 && x === x).length, all = c.cols * c.rows;
              return (
                <div key={c.id} class="proj-result">
                  <span class="dot" style={{ background: `rgb(${PALETTE[i % PALETTE.length].join(',')})` }} />
                  <span class="grow">{c.name}</span>
                  <span class={`small ${seen / all > 0.6 ? '' : 'warn'}`}>{Math.round((100 * seen) / all)} % seen</span>
                </div>
              );
            })}
            {problems.map((p, i) => <p key={i} class="hint warn">{p}</p>)}
            <div class="col" style={{ marginTop: '10px' }}>
              <button class="primary" onClick={() => (step.value = 'content')}>Next: content area ›</button>
              {s.area && <button onClick={applySame} title="After projectors moved a little: keep the content where it was drawn and apply the new measurement">Apply with the same content area</button>}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}

/** Calibrated outputs start from an untouched warp: fine adjustment applies on top of the map. */
function resetWarps(ids: string[]) {
  const ident = { corners: [[0, 0], [1, 0], [1, 1], [0, 1]] as [V2, V2, V2, V2], grid: { cols: 2, rows: 2, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] as V2[] } };
  const site = siteProfile.value.outputs ?? {};
  for (const id of ids) if (site[id]?.warp) api('/api/site/output', { id, patch: { warp: null } }).catch(() => {});
  const changed = doc.value!.installation.outputs.some((o) => ids.includes(o.id) && JSON.stringify(o.warp) !== JSON.stringify(ident));
  if (changed) update((x) => { for (const o of x.installation.outputs) if (ids.includes(o.id)) o.warp = structuredClone(ident); });
}

// ---------------------------------------------------------------- 2b. aim projectors at 3D objects

function PickStep() {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const outs = inst.outputs.filter((o) => o.source.type === 'surface');
  const [outId, setOutId] = useState(outs[0]?.id ?? '');
  const o = outs.find((x) => x.id === outId);
  const res = (o?.resolution ?? [1920, 1080]) as V2;
  const [world, setWorld] = useState<V3 | null>(null);
  const [at, setAt] = useState<V2>([res[0] / 2, res[1] / 2]);
  const [result, setResult] = useState<PoseResult | null>(null);
  const pad = useRef<HTMLDivElement>(null);
  const pairs = (o && pickPairs.value[o.id]) || [];
  const setPairs = (list: { world: V3; px: V2 }[]) => o && (pickPairs.value = { ...pickPairs.value, [o.id]: list });

  // The projector shows a crosshair where the next spot is.
  useEffect(() => {
    if (!o) return;
    api('/api/windows/command', { cmd: 'pattern', pattern: 'sl', target: o.id, sl: { kind: 'cross', at, color: [0.25, 1, 0.45] } }).catch(() => {});
  }, [o?.id, at[0], at[1]]);
  useEffect(() => () => { if (o) api('/api/windows/command', { cmd: 'pattern', pattern: null, target: o.id }).catch(() => {}); }, [o?.id]);

  if (!o) return (
    <div class="proj-3col">
      <aside class="proj-side scroll"><ModeTabs /><p class="hint">No output lights a 3D surface. Add a surface and a projector in Arrange (3D stage), or use the camera for flat, curved, dome and ring screens.</p></aside>
      <main class="proj-center" /><aside class="proj-side right" />
    </div>
  );
  const fromPad = (e: { clientX: number; clientY: number }) => {
    const r = pad.current!.getBoundingClientRect();
    setAt([Math.round(Math.min(Math.max(0, ((e.clientX - r.left) / r.width) * res[0]), res[0] - 1)), Math.round(Math.min(Math.max(0, ((e.clientY - r.top) / r.height) * res[1]), res[1] - 1))]);
  };
  const nudge = (e: KeyboardEvent) => {
    const k = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -k : e.key === 'ArrowRight' ? k : 0, dy = e.key === 'ArrowUp' ? -k : e.key === 'ArrowDown' ? k : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    setAt([Math.min(Math.max(0, at[0] + dx), res[0] - 1), Math.min(Math.max(0, at[1] + dy), res[1] - 1)]);
  };
  const usePair = () => {
    if (!world) return;
    setPairs([...pairs, { world, px: at }]);
    setWorld(null);
  };
  const solve = () => {
    const r = solvePose(pairs, res);
    setResult(r);
    if (!r) return toast('Could not work out the projector: pick spots spread over the object (not all on one flat face).', 'warn', 7000);
    setInst((i) => {
      const t2 = i.outputs.find((x) => x.id === o.id);
      if (t2?.source.type === 'surface') t2.source.projector = r.projector;
    });
    toast(`${o.name} aimed: ${r.rms.toFixed(1)} px from the picked spots on average.`, r.rms < 4 ? 'ok' : 'warn', 6000);
  };
  return (
    <div class="proj-3col">
      <aside class="proj-side scroll">
        <ModeTabs />
        <Field label="Projector"><Select value={o.id} onChange={(id) => { setOutId(id); setWorld(null); setResult(null); }} options={outs.map((x) => [x.id, x.name] as [string, string])} /></Field>
        <ol class="small proj-steps-list">
          <li>Click a spot you can find on the real object (a corner, a tip, a mark) on the model.</li>
          <li>Move the crosshair the projector shows onto that spot: drag on the picture (right) or use the arrow keys (Shift: 10 pixels).</li>
          <li>Use the pair. With six or more spots spread over the object, aim the projector.</li>
        </ol>
        <div class="col">
          <button class="primary" disabled={!world} onClick={usePair}>Use this pair ({pairs.length + (world ? 1 : 0)})</button>
          <button disabled={pairs.length < 6} onClick={solve}>Aim the projector{pairs.length < 6 ? ` (${pairs.length}/6)` : ''}</button>
        </div>
        {result && <p class={`hint ${result.rms < 4 ? '' : 'warn'}`}>Average error {result.rms.toFixed(1)} px. {result.rms < 4 ? 'Good.' : 'Check the pairs: one spot may be picked wrongly.'}</p>}
        <h3>Pairs</h3>
        {!pairs.length && <div class="small muted">None yet.</div>}
        {pairs.map((p, i) => (
          <div key={i} class="proj-result small">
            <span class="grow mono">{i + 1}. ({p.world.map((x) => x.toFixed(2)).join(', ')}) → {Math.round(p.px[0])}, {Math.round(p.px[1])}</span>
            <button class="small ghost" onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        {pairs.length > 0 && <button class="small ghost" onClick={() => setPairs([])}>Clear all</button>}
      </aside>
      <main class="proj-center flush">
        <Stage3D inst={inst} selected={{ kind: 'output', id: o.id }} gizmo="none" pick onPoint={setWorld} marks={[...pairs.map((p) => p.world), ...(world ? [world] : [])]}
          onSelect={() => {}} onProjector={() => {}} onSurface={() => {}} />
      </main>
      <aside class="proj-side right">
        <h3>{o.name}'s picture</h3>
        <div ref={pad} class="proj-pad" tabIndex={0} style={{ aspectRatio: `${res[0]} / ${res[1]}` }} onKeyDown={nudge as any}
          onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); (e.currentTarget as HTMLElement).focus(); fromPad(e); }}
          onPointerMove={(e) => e.buttons && fromPad(e)}>
          {pairs.map((p, i) => <span key={i} class="proj-pad-dot" style={{ left: `${(p.px[0] / res[0]) * 100}%`, top: `${(p.px[1] / res[1]) * 100}%` }}>{i + 1}</span>)}
          <span class="proj-pad-cross" style={{ left: `${(at[0] / res[0]) * 100}%`, top: `${(at[1] / res[1]) * 100}%` }} />
        </div>
        <div class="small muted mono">{Math.round(at[0])}, {Math.round(at[1])} of {res[0]} × {res[1]}</div>
        <p class="hint">{world ? 'Spot picked on the model: now place the crosshair on it.' : 'Pick a spot on the model first.'}</p>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- 3. content area

function ContentStep() {
  const s = session.value;
  const d = doc.value!;
  const [showCov, setShowCov] = useState(true);
  const [busy, setBusy] = useState(false);
  const saveLater = useRef(0);
  if (!s) return <div class="proj-empty"><Empty>Measure the outputs with a camera first. <button onClick={() => (step.value = 'calibrate')}>Calibrate ›</button></Empty></div>;
  const area = s.area ?? defaultArea('outline', s.captured, s.camera);
  const setArea = (a: ContentArea) => {
    session.value = { ...session.value!, area: a };
    clearTimeout(saveLater.current);
    saveLater.current = window.setTimeout(() => session.value && saveSession(session.value).catch(() => {}), 1200);
  };
  const apply = async () => {
    setBusy(true);
    try {
      const inst = effectiveInstallation(d, siteProfile.value);
      const cur = { ...session.value!, area };
      session.value = cur;
      const w = await applySession(cur, inst.outputs, d.screens);
      await saveSession(cur);
      resetWarps(cur.captured.map((c) => c.id));
      w.forEach((x) => toast(x, 'warn', 7000));
      toast('Applied: every measured output now plays its own warp and blend.', 'ok');
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  const scr = d.screens.find((x) => x.id === s.screen);
  return (
    <div class="proj-3col">
      <aside class="proj-side scroll">
        <h3>Content area</h3>
        <Field label="Screen shape">
          <Select value={area.kind} onChange={(k) => setArea(defaultArea(k, s.captured, s.camera))} options={[['outline', 'Flat or curved screen'], ['dome', 'Dome (fisheye camera inside)'], ['ring', 'Ring or cylinder around viewers (fisheye camera)']]} />
        </Field>
        <Field label="Picture from screen">
          <Select value={s.screen} onChange={(screen) => (session.value = { ...s, screen })} options={d.screens.map((x) => [x.id, `${x.name} (${x.width}×${x.height})`] as [string, string])} />
        </Field>
        {area.kind === 'outline' && <p class="hint">Drag the four corners onto the corners of the screen (or of the area the picture should fill). For curved screens click an edge to add a point and drag it onto the screen's edge; double-click a point to remove it. Four corners alone keep a flat screen's perspective exact.</p>}
        {area.kind === 'dome' && <p class="hint">Drag the circle onto the dome's rim and the ▼ handle to the front. The screen's picture is a dome master (fisheye){scr && scr.width !== scr.height ? ': this screen is not square' : ''}.</p>}
        {area.kind === 'ring' && (
          <>
            <p class="hint">Drag the inner circle onto the screen's top edge and the outer one onto its bottom; the ● handle marks where the picture starts. The screen's picture is a panorama.</p>
            <Field label="Panorama covers (degrees)"><Num value={area.arc} min={10} max={360} step={5} onChange={(arc) => setArea({ ...area, arc })} /></Field>
          </>
        )}
        <div class="col">
          <button onClick={() => setArea(defaultArea(area.kind, s.captured, s.camera))}>Fit to what the projectors light</button>
          <Check value={showCov} onChange={setShowCov} label="Show which projector lights what" />
        </div>
      </aside>
      <main class="proj-center">
        <AreaEditor s={s} area={area} showCoverage={showCov} onArea={setArea} />
      </main>
      <aside class="proj-side right scroll">
        <button class="primary big" disabled={busy} onClick={apply}>{busy ? 'Applying…' : 'Apply to the outputs'}</button>
        <p class="hint">Works out each output's warp (where every pixel's content comes from), its blend in overlaps and brightness matching, and keeps them on this computer for this site. Followers copy them.</p>
        <button onClick={() => (step.value = 'blend')}>Next: blend & colour ›</button>
      </aside>
    </div>
  );
}

type Grab =
  | { kind: 'corner'; i: number }
  | { kind: 'edge'; e: number; i: number }
  | { kind: 'center' | 'radius' | 'front' | 'inner' | 'outer' | 'start' };

function AreaEditor(p: { s: Session; area: ContentArea; showCoverage: boolean; onArea: (a: ContentArea) => void }) {
  const { w, h } = p.s.camera;
  const svg = useRef<SVGSVGElement>(null);
  const [grab, setGrab] = useState<Grab | null>(null);
  const a = p.area;
  const R = Math.max(w, h) / 110;
  const toCam = (e: { clientX: number; clientY: number }): V2 => {
    const el = svg.current!, pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const r = pt.matrixTransform(el.getScreenCTM()!.inverse());
    return [r.x, r.y];
  };
  const lines = useMemo(() => gridLines(a), [JSON.stringify(a)]);
  const move = (e: PointerEvent) => {
    if (!grab) return;
    const [x, y] = toCam(e);
    if (a.kind === 'outline') {
      const n = structuredClone(a);
      if (grab.kind === 'corner') n.corners[grab.i] = [x, y];
      else if (grab.kind === 'edge') n.edges[grab.e][grab.i] = [x, y];
      p.onArea(n);
    } else if (a.kind === 'dome') {
      const dx = x - a.center[0], dy = y - a.center[1];
      if (grab.kind === 'center') p.onArea({ ...a, center: [x, y] });
      else if (grab.kind === 'radius') p.onArea({ ...a, radius: Math.max(10, Math.hypot(dx, dy)) });
      else if (grab.kind === 'front') p.onArea({ ...a, rotation: (Math.atan2(dy, dx) * 180) / Math.PI - 90 });
    } else {
      const dx = x - a.center[0], dy = y - a.center[1], r = Math.hypot(dx, dy);
      if (grab.kind === 'center') p.onArea({ ...a, center: [x, y] });
      else if (grab.kind === 'inner') p.onArea({ ...a, inner: Math.min(r, a.outer - 5) });
      else if (grab.kind === 'outer') p.onArea({ ...a, outer: Math.max(r, a.inner + 5) });
      else if (grab.kind === 'start') p.onArea({ ...a, start: (Math.atan2(dy, dx) * 180) / Math.PI });
    }
  };
  const handle = (key: string, at: V2, g: Grab, cls = '', title = '', onDbl?: () => void) => (
    <circle key={key} cx={at[0]} cy={at[1]} r={R} class={`proj-handle ${cls}`} onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as Element).setPointerCapture(e.pointerId); setGrab(g); }}
      onDblClick={onDbl}><title>{title}</title></circle>
  );
  const addEdgePoint = (e: PointerEvent, edge: number) => {
    if (a.kind !== 'outline') return;
    const at = toCam(e);
    const [tl, tr, br, bl] = a.corners;
    const ends: [V2, V2][] = [[tl, tr], [tr, br], [bl, br], [tl, bl]];
    const pts = [ends[edge][0], ...a.edges[edge], ends[edge][1]];
    // Insert between the two control points whose segment is nearest.
    let best = 0, bd = Infinity;
    for (let k = 0; k < pts.length - 1; k++) {
      const d = segDist(at, pts[k], pts[k + 1]);
      if (d < bd) { bd = d; best = k; }
    }
    const n = structuredClone(a);
    n.edges[edge].splice(best, 0, at);
    p.onArea(n);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setGrab({ kind: 'edge', e: edge, i: best });
  };
  return (
    <div class="proj-cam">
      <svg ref={svg} viewBox={`0 0 ${w} ${h}`} class="proj-area" onPointerMove={move as any} onPointerUp={() => setGrab(null)}>
        <image href={p.s.snapshot} width={w} height={h} />
        {p.showCoverage && <image href={p.s.coverage} width={w} height={h} opacity={0.45} />}
        {lines.grid.map((l, i) => <polyline key={`g${i}`} points={l} class="proj-gridline" />)}
        {lines.edges.map((l, i) => <polyline key={`e${i}`} points={l} class="proj-edge" />)}
        {a.kind === 'outline' && lines.edges.map((l, i) => <polyline key={`h${i}`} points={l} class="proj-edge-hit" style={{ strokeWidth: `${R * 1.6}` }} onPointerDown={(e) => addEdgePoint(e as any, i)}><title>Click to add a point on this edge</title></polyline>)}
        {a.kind === 'outline' && a.corners.map((c, i) => handle(`c${i}`, c, { kind: 'corner', i }, 'corner', ['top left', 'top right', 'bottom right', 'bottom left'][i]))}
        {a.kind === 'outline' && a.edges.map((pts, e) => pts.map((q, i) => handle(`p${e}-${i}`, q, { kind: 'edge', e, i }, 'edge', 'Drag onto the screen edge; double-click to remove', () => {
          const n = structuredClone(a);
          n.edges[e].splice(i, 1);
          p.onArea(n);
        })))}
        {a.kind === 'dome' && (
          <>
            {handle('center', a.center, { kind: 'center' }, 'corner', 'Dome centre (zenith)')}
            {handle('radius', [a.center[0] + a.radius, a.center[1]], { kind: 'radius' }, 'edge', 'Dome rim')}
            {handle('front', rot(a.center, a.radius * 0.85, a.rotation + 90), { kind: 'front' }, 'front', 'Front (bottom of the dome picture)')}
          </>
        )}
        {a.kind === 'ring' && (
          <>
            {handle('center', a.center, { kind: 'center' }, 'corner', 'Centre (straight up)')}
            {handle('inner', rot(a.center, a.inner, a.start + 8), { kind: 'inner' }, 'edge', 'Top edge of the screen')}
            {handle('outer', rot(a.center, a.outer, a.start + 8), { kind: 'outer' }, 'edge', 'Bottom edge of the screen')}
            {handle('start', rot(a.center, (a.inner + a.outer) / 2, a.start), { kind: 'start' }, 'front', 'Where the panorama starts')}
          </>
        )}
      </svg>
    </div>
  );
}

const rot = (c: V2, r: number, deg: number): V2 => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];

function segDist(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Lines of constant u and v drawn on the camera picture, and the area's edges. */
function gridLines(a: ContentArea): { grid: string[]; edges: string[] } {
  const fmt = (pts: V2[]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const grid: string[] = [], edges: string[] = [];
  const S = 32;
  if (a.kind === 'outline') {
    const o = new OutlineArea(a);
    const line = (f: (t: number) => V2) => fmt(Array.from({ length: S + 1 }, (_, i) => f(i / S)));
    for (let k = 1; k < 10; k++) {
      grid.push(line((t) => o.toCamera(k / 10, t)));
      grid.push(line((t) => o.toCamera(t, k / 10)));
    }
    edges.push(line((t) => o.toCamera(t, 0)), line((t) => o.toCamera(1, t)), line((t) => o.toCamera(t, 1)), line((t) => o.toCamera(0, t)));
    return { grid, edges };
  }
  const circle = (r: number, from = 0, to = 360) => fmt(Array.from({ length: 65 }, (_, i) => rot(a.center, r, from + ((to - from) * i) / 64)));
  if (a.kind === 'dome') {
    for (const f of [0.25, 0.5, 0.75]) grid.push(circle(a.radius * f));
    for (let k = 0; k < 12; k++) grid.push(fmt([a.center, rot(a.center, a.radius, a.rotation + 90 + k * 30)]));
    edges.push(circle(a.radius));
    return { grid, edges };
  }
  for (const f of [0.25, 0.5, 0.75]) grid.push(circle(a.inner + (a.outer - a.inner) * f, a.start, a.start + a.arc));
  for (let k = 0; k <= 12; k++) {
    const ang = a.start + (a.arc * k) / 12;
    grid.push(fmt([rot(a.center, a.inner, ang), rot(a.center, a.outer, ang)]));
  }
  edges.push(circle(a.inner, a.start, a.start + a.arc), circle(a.outer, a.start, a.start + a.arc));
  return { grid, edges };
}

// ---------------------------------------------------------------- 4. blend & colour

function BlendStep() {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const s = session.value;
  const calibrated = inst.outputs.filter((o) => o.calib?.v);
  const [busy, setBusy] = useState(false);
  const opts = s?.options ?? DEFAULT_OPTIONS;
  const first = calibrated[0];
  const [gamma, setGamma] = useState(first?.blend.gamma ?? 2.2);
  const [lift, setLift] = useState(first?.color.blackLift ?? 0);
  const later = useRef(0);
  const setOpts = (patch: Partial<typeof opts>) => s && (session.value = { ...s, options: { ...opts, ...patch } });
  const setAll = (patch: (o: Output) => Partial<Output>) => {
    clearTimeout(later.current);
    later.current = window.setTimeout(() => {
      for (const o of calibrated) api('/api/site/output', { id: o.id, patch: patch(o) }).catch(errorToast);
    }, 250);
  };
  const apply = async () => {
    if (!s) return;
    setBusy(true);
    try {
      const w = await applySession(s, inst.outputs, d.screens);
      await saveSession(s);
      w.forEach((x) => toast(x, 'warn', 7000));
      toast('Blend and matching applied.', 'ok');
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="proj-2col">
      <aside class="proj-side scroll">
        {!calibrated.length && <p class="hint warn">No output plays a camera calibration yet: these settings apply to calibrated outputs. Outputs placed by hand blend with their own settings (Arrange → select an output).</p>}
        <h3>Blend</h3>
        <Field label="Blend curve" hint="1 = straight ramps; 2 = smooth (usual); higher = a steeper middle"><Range value={opts.curve} min={1} max={4} step={0.25} onChange={(curve) => setOpts({ curve })} /></Field>
        <Field label="Projector gamma" hint="Turns light weights into pixel values; 2.2 suits most projectors. Raise it if overlaps look dark, lower it if they look bright.">
          <Range value={gamma} min={1} max={3.2} step={0.05} onChange={(g) => { setGamma(g); setAll((o) => ({ blend: { ...o.blend, gamma: g } })); }} />
        </Field>
        <Field label="Black level lift" hint="Raises black where fewer projectors overlap, so a black picture looks even. Check with the Black test pattern.">
          <Range value={lift} min={0} max={0.15} step={0.005} onChange={(v) => { setLift(v); setAll((o) => ({ color: { ...o.color, blackLift: v } })); }} />
        </Field>
        <h3>Brightness and colour</h3>
        <Check value={opts.matchBrightness} onChange={(v) => setOpts({ matchBrightness: v })} label="Match brightness between projectors" />
        <Field label="Even out bright spots" hint="Dims each projector's brighter middle towards its edges, as the camera saw it"><Range value={opts.even} min={0} max={1} step={0.05} onChange={(even) => setOpts({ even })} /></Field>
        <Check value={opts.matchColour} onChange={(v) => setOpts({ matchColour: v })} label="Match colours (measured red, green and blue)" hint={s?.captured.some((c) => c.rgb) ? '' : 'Measure with "Measure colours too" first'} />
        <button class="primary big" disabled={busy || !s?.area} onClick={apply}>{busy ? 'Applying…' : 'Apply'}</button>
        <p class="hint">The view shows every output; tick “Blend weights” there to see each one's weights as grey.</p>
      </aside>
      <main class="proj-center flush"><DisplaysView /></main>
    </div>
  );
}

// ---------------------------------------------------------------- 6. check & export

function CheckStep() {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const calibrated = inst.outputs.filter((o) => o.calib?.v);
  const [mpcdiOut, setMpcdiOut] = useState(false);
  const [mpcdiIn, setMpcdiIn] = useState<{ file: string; info: MpcdiInfo } | null>(null);
  const exportAll = async () => {
    const [dir] = await dialog({ kind: 'folder', title: 'Export calibration to folder' });
    if (!dir) return;
    try {
      const r = await api('/api/calib/export', { dir });
      toast(`Exported ${r.files.length} files to ${dir}`, 'ok', 6000);
    } catch (e) { errorToast(e); }
  };
  const importFile = async () => {
    const [file] = await dialog({ kind: 'open', title: 'Import a calibration', filters: [{ name: 'Calibration', ext: ['json'] }] });
    if (!file) return;
    try {
      const r = await api('/api/calib/import', { file });
      toast(`Imported ${r.count} calibration map(s)`, 'ok');
    } catch (e) { errorToast(e); }
  };
  const importMpcdi = async () => {
    const [file] = await dialog({ kind: 'open', title: 'Import an MPCDI file', filters: [{ name: 'MPCDI', ext: ['mpcdi', 'xml'] }] });
    if (!file) return;
    try {
      setMpcdiIn({ file, info: await api<MpcdiInfo>('/api/calib/mpcdi/inspect', { file }) });
    } catch (e) { errorToast(e); }
  };
  const remove = async (o: Output) => {
    if (!(await confirmBox(`Remove ${o.name}'s calibration?`, 'It plays its corner pin, grid and blend settings again.', 'Remove', true))) return;
    api(`/api/calib/${encodeURIComponent(o.id)}`, undefined, 'DELETE').catch(errorToast);
  };
  return (
    <div class="proj-2col right">
      <main class="proj-center flush"><DisplaysView /></main>
      <aside class="proj-side right scroll">
        <h3>Calibrated outputs</h3>
        {!calibrated.length && <Empty>None on this computer yet.</Empty>}
        {calibrated.map((o) => (
          <div key={o.id} class="proj-result">
            <span class="grow">{o.name}</span>
            <span class="small muted">{o.calib?.at ?? ''}</span>
            <button class="small ghost" title="Remove this output's calibration" onClick={() => remove(o)}>✕</button>
          </div>
        ))}
        <p class="hint">Corner and grid handles (left) fine-adjust any output, calibrated ones included; masks hide parts of an output. Use the Content grid test pattern to check that overlapping projectors draw the same lines.</p>
        <AlignmentCheck />
        <h3>Export and import</h3>
        <div class="col">
          <button disabled={!calibrated.length} onClick={() => setMpcdiOut(true)} title="VESA MPCDI (2D profile) for media servers and players">Export MPCDI…</button>
          <button onClick={importMpcdi} title="Warp and blend maps another calibration system made">Import MPCDI…</button>
          <button disabled={!calibrated.length} onClick={exportAll}>Export calibration…</button>
          <button onClick={importFile}>Import calibration…</button>
        </div>
        <p class="hint">MPCDI is the common file for warp and blend between calibration systems and players. Export calibration writes each output's warp and blend map as a PFM image (red = content x, green = content y, blue = blend weight) for other players, and calibration.json to import on another computer.</p>
      </aside>
      {mpcdiOut && <MpcdiExport onClose={() => setMpcdiOut(false)} />}
      {mpcdiIn && <MpcdiImport file={mpcdiIn.file} info={mpcdiIn.info} onClose={() => setMpcdiIn(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- MPCDI

interface MpcdiInfo {
  profile: string;
  version: string;
  buffers: { id: string; res: [number, number]; regions: { id: string; res: [number, number]; rect: number[]; warp: boolean; alpha: boolean; beta: boolean }[] }[];
  problems: string[];
}

function MpcdiExport(p: { onClose: () => void }) {
  const [scale, setScale] = useState(recall('mpcdi-scale', '1'));
  const [bits, setBits] = useState(recall('mpcdi-bits', '16'));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    remember('mpcdi-scale', scale);
    remember('mpcdi-bits', bits);
    const title = (doc.value?.title || 'calibration').replace(/[^\w\- ]+/g, '').trim() || 'calibration';
    const [file] = await dialog({ kind: 'save', title: 'Save the MPCDI file', name: `${title}.mpcdi`, filters: [{ name: 'MPCDI', ext: ['mpcdi'] }] });
    if (!file) return;
    setBusy(true);
    try {
      const r = await api('/api/calib/mpcdi/export', { file, scale: Number(scale), bits: Number(bits) });
      toast(`Saved ${r.regions.length} region${r.regions.length === 1 ? '' : 's'} to ${r.file} (${(r.bytes / 1048576).toFixed(1)} MB)`, 'ok', 7000);
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Export MPCDI" onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save…'}</button></>}>
      <p class="hint">A VESA MPCDI file (2D profile) for media servers and players: one region per calibrated output with its warp, its blend (alpha) map and, with black level lift, its beta map. Fine adjustment, masks, brightness matching and colour gains are drawn in.</p>
      <Field label="Warp map detail"><Select value={scale} onChange={setScale} options={[['1', 'Every pixel (exact)'], ['2', 'Every 2nd pixel (4× smaller)'], ['4', 'Every 4th pixel (16× smaller)']]} /></Field>
      <Field label="Blend maps" hint="16-bit avoids steps in dark blend edges; choose 8-bit for players that only read 8-bit pictures"><Select value={bits} onChange={setBits} options={[['16', '16-bit'], ['8', '8-bit']]} /></Field>
    </Modal>
  );
}

function MpcdiImport(p: { file: string; info: MpcdiInfo; onClose: () => void }) {
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const outs = inst.outputs;
  const regions = p.info.buffers.flatMap((b) => b.regions);
  const [assign, setAssign] = useState<Record<string, string>>(() => {
    const a: Record<string, string> = {};
    const used = new Set<string>();
    const take = (r: string, o?: Output) => { if (o) { a[r] = o.id; used.add(o.id); } };
    for (const r of regions) take(r.id, outs.find((o) => !used.has(o.id) && o.name.trim().toLowerCase() === r.id.trim().toLowerCase()));
    const pool = outs.filter((o) => o.kind === 'projector').length ? outs.filter((o) => o.kind === 'projector') : outs;
    for (const r of regions) if (!a[r.id]) take(r.id, pool.find((o) => !used.has(o.id) && o.resolution[0] === r.res[0] && o.resolution[1] === r.res[1]) ?? pool.find((o) => !used.has(o.id)));
    return a;
  });
  const firstScreen = Object.values(assign).map((id) => outs.find((o) => o.id === id)?.source).find((src) => src?.type === 'screen') as { screen: string } | undefined;
  const [screen, setScreen] = useState(firstScreen?.screen ?? d.screens[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const usable = p.info.profile.toLowerCase() === '2d';
  const go = async () => {
    setBusy(true);
    try {
      const r = await api('/api/calib/mpcdi/import', { file: p.file, screen, assign });
      resetWarps(r.outputs);
      toast(`Imported ${r.count} region${r.count === 1 ? '' : 's'}: those outputs now play the file's warp and blend.`, 'ok', 7000);
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Import MPCDI" wide onClose={p.onClose} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={busy || !usable || !Object.values(assign).some(Boolean)} onClick={go}>{busy ? 'Importing…' : 'Import'}</button></>}>
      <div class="small muted mono">{p.file}</div>
      <div class="small muted">Profile {p.info.profile || '?'} · version {p.info.version || '?'} · {regions.length} region{regions.length === 1 ? '' : 's'}</div>
      {p.info.problems.map((x, i) => <p key={i} class="hint warn">{x}</p>)}
      <Field label="The file's content is the picture of" hint="The screen whose content the regions show (MPCDI's buffer)">
        <Select value={screen} onChange={setScreen} options={d.screens.map((x) => [x.id, `${x.name} (${x.width}×${x.height})`] as [string, string])} />
      </Field>
      <table class="mpcdi-regions">
        <thead><tr><th>Region</th><th>Size</th><th>Maps</th><th>Plays on</th></tr></thead>
        <tbody>
          {regions.map((r) => (
            <tr key={r.id}>
              <td>{r.id}</td>
              <td class="mono">{r.res[0]}×{r.res[1]}</td>
              <td class="small muted">{[r.warp && 'warp', r.alpha && 'blend', r.beta && 'black level'].filter(Boolean).join(', ') || '—'}</td>
              <td><Select value={assign[r.id] ?? ''} onChange={(v) => setAssign({ ...assign, [r.id]: v })} options={[['', '— leave out'], ...outs.map((o) => [o.id, `${o.name} · ${o.resolution[0]}×${o.resolution[1]}`] as [string, string])]} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="hint">Each chosen output then plays the region's warp and blend as its camera calibration (fine adjustment and masks still apply on top). Colour gains and black level lift in the file go into the output's colour settings.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- keeping it aligned

function AlignmentCheck() {
  const s = session.value;
  const d = doc.value!;
  const inst = effectiveInstallation(d, siteProfile.value);
  const [status, setStatus] = useState<{ text: string; frac: number } | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const checker = useRef<Checker | null>(null);
  const measured = s?.captured.filter((c) => inst.outputs.some((o) => o.id === c.id && o.calib?.v)) ?? [];
  const descs: CameraDesc[] = s?.cameras?.map((c) => c.desc) ?? (() => {
    const id = recall('camera', 'sim');
    return [id.startsWith('sim') ? { kind: 'sim', id, label: 'Simulator' } : id === 'net' ? { kind: 'snapshot', id: 'net', label: recall('url', ''), url: recall('url', '') } : { kind: 'webcam', id, label: 'Camera' }] as CameraDesc[];
  })();
  const run = async () => {
    if (!s) return;
    setResult(null);
    const outs = inst.outputs.filter((o) => measured.some((c) => c.id === o.id));
    const opened: CameraSource[] = [];
    try {
      setStatus({ text: 'Opening the camera', frac: 0 });
      let ch: Checker | null = null;
      for (const desc of descs) opened.push(await openSource(desc, outs, () => ch?.showing ?? new Map()));
      const sim = opened.every((c) => c.kind === 'sim');
      ch = new Checker(opened, outs, s, sim ? 0 : Number(recall('settle', '350')), (text, frac) => setStatus({ text, frac }));
      checker.current = ch;
      if (!sim) await sleep(1200);
      setResult(await ch.check());
    } catch (e) {
      if (!checker.current?.stopped) errorToast(e);
    } finally {
      opened.forEach((c) => c.close());
      checker.current = null;
      setStatus(null);
    }
  };
  const apply = async (opts: { outputs: string[]; cameras: number[] }) => {
    if (!s || !result) return;
    try {
      const next = realign(s, result, opts);
      session.value = next;
      await saveSession(next);
      if (opts.outputs.length) {
        const w = await applySession(next, inst.outputs, d.screens);
        w.forEach((x) => toast(x, 'warn', 7000));
      }
      toast(opts.outputs.length ? `Re-aligned ${opts.outputs.length} output${opts.outputs.length === 1 ? '' : 's'} with the same content area.` : 'The camera’s new position is now the reference; the projectors keep their maps.', 'ok', 7000);
      setResult(null);
    } catch (e) { errorToast(e); }
  };
  const moved = result?.outputs.filter((o) => !o.problem && o.drift.median > MOVED_PX && !result.cameraMoved[o.camera]) ?? [];
  const camMoved = result?.cameraMoved.map((m, i) => (m ? i : -1)).filter((i) => i >= 0) ?? [];
  return (
    <>
      <h3>Alignment check</h3>
      <p class="hint">Shows a few dots on every calibrated projector and compares them with the measurement, using the same camera{descs.length > 1 ? 's' : ''}. Projectors that moved a little are re-aligned without measuring again.</p>
      {!measured.length && <p class="hint">Needs a camera calibration measured on this computer (Calibrate).</p>}
      {status
        ? <button class="danger" onClick={() => checker.current && (checker.current.stopped = true)}>■ Stop</button>
        : <button disabled={!measured.length} onClick={run}>Check alignment</button>}
      {status && <div class="proj-progress"><div style={{ width: `${Math.round(status.frac * 100)}%` }} /></div>}
      {status && <div class="small">{status.text}</div>}
      {result && (
        <div class="proj-check-result">
          {result.outputs.map((o) => {
            const m = o.drift.median;
            const state = o.problem ? ['red', 'not found'] : result.cameraMoved[o.camera] ? ['blue', 'camera moved'] : m > 2 ? ['red', `moved ${m.toFixed(1)} px`] : m > MOVED_PX ? ['', `moved ${m.toFixed(1)} px`] : ['green', 'in place'];
            return (
              <div key={o.id} class="proj-check-row" title={o.problem ?? `${o.drift.found} of ${o.drift.total} dots · median ${m.toFixed(2)} projector px (${o.drift.cameraPx.toFixed(2)} camera px), largest ${o.drift.max.toFixed(2)} px`}>
                <span class="grow">{o.name}</span>
                <span class={`pill ${state[0]}`}>{state[1]}</span>
              </div>
            );
          })}
          {result.outputs.filter((o) => o.problem).map((o) => <p key={o.id} class="hint warn">{o.name}: {o.problem}</p>)}
          {camMoved.map((i) => (
            <div key={i} class="col" style={{ marginTop: '8px' }}>
              <p class="hint">{descs[i]?.label ?? 'The camera'} moved (everything it sees shifted the same way, by {result.cameraMoved[i]!.px.toFixed(1)} camera pixels): the projectors are probably where they were.</p>
              <button onClick={() => apply({ outputs: [], cameras: [i] })}>Use the camera’s new position</button>
              <button class="ghost" onClick={() => apply({ outputs: result.outputs.filter((o) => o.views.some((v) => v.camera === i) && !o.problem).map((o) => o.id), cameras: [] })}>No: the projectors moved — re-align them</button>
            </div>
          ))}
          {!camMoved.length && !moved.length && !result.outputs.some((o) => o.problem) && <p class="hint">Everything is where it was measured.</p>}
          {moved.length > 0 && <button class="primary" style={{ marginTop: '8px' }} onClick={() => apply({ outputs: moved.map((o) => o.id), cameras: [] })}>Re-align {moved.length} output{moved.length === 1 ? '' : 's'}</button>}
        </div>
      )}
    </>
  );
}
