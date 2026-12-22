// Motion workspace (animatronics): a figure's channels (servos, steppers, PWM, DMX) with sliders to pose it, the
// figure in 3D, a timeline of keys and curves with its sound, recording movement live (sliders, game controller),
// lip-sync from the sound, driving the hardware live, finding a motor's ends, uploading the firmware and exporting
// the animations to play on the board on their own.

import '../../styles/motion.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import * as THREE from 'three';
import type { MotionChannel, MotionChannelKind, MotionController, MotionRig } from '../../shared/model';
import { newId } from '../../shared/model';
import { api, assetUrl, saveFile } from '../../shared/api';
import { Check, Color, Field, Modal, Num, Range, Select, Text, confirmBox, errorToast, promptBox, toast } from '../../ui/kit';
import { assetsOf, doc, update } from '../state';
import { usePorts } from '../circuits/dialogs';
import { lipSync, simplify, tidy, toUnits } from '../../engine/motion/curve';
import { FigurePose, builtinFigure, BUILTIN_PARTS } from '../../engine/motion/figure';
import { MOTION_BOARDS, motionSketch } from '../../engine/motion/firmware';
import { CurveEditor, DopeSheet, decodeSound, pxPerSec, scrollT } from './timeline';
import {
  changeClip, changeRig, clipId, copyKeys, currentClip, currentRig, deleteSelectedKeys, inspect, keyNow, live, motionCommand, newClip, newRig,
  pasteKeys, playhead, playing, pose, recording, rigId, rigs, selChannels, selKeys, sendLive, track, valuesNow,
} from './state';

const figureNames = signal<string[]>([]);
const status = signal<{ rigs: { id: string; playing: string | null }[]; ports: { port: string; open: boolean; error: string | null }[] } | null>(null);

export function MotionWorkspace() {
  const r = currentRig();
  if (!r) {
    return (
      <div class="empty" style={{ maxWidth: '760px', margin: '40px auto', textAlign: 'left' }}>
        <h2>Motion</h2>
        <p>Animatronics: figures moved by servos, steppers and lights. Pose them with sliders, set keys on a timeline with smooth curves, record movement live, make a mouth follow a sound, drive the motors live, and put the animations on the board to play on their own.</p>
        <div class="row" style={{ gap: '8px' }}>
          <button class="primary" onClick={() => newRig('head')}>A talking head</button>
          <button onClick={() => newRig('arm')}>A robot arm</button>
          <button onClick={() => newRig('empty')}>An empty figure</button>
        </div>
      </div>
    );
  }
  return <Editor key={r.id} />;
}

function Editor() {
  const r = currentRig()!;
  const clip = currentClip(r);
  const audio = useRef<HTMLAudioElement | null>(null);
  const clock = useRef<{ t0: number; at: number } | null>(null);
  const rec = useRef<{ from: number; points: Map<string, [number, number][]> } | null>(null);
  const [dialog, setDialog] = useState<'firmware' | 'lipsync' | 'export' | null>(null);
  const [newMenu, setNewMenu] = useState(false);

  // The playback clock: the sound's when there is one.
  const play = () => {
    const c = currentClip();
    if (!c) return;
    if (playhead.value >= c.duration - 1e-3) playhead.value = 0;
    pose.value = {};
    playing.value = true;
    clock.current = { t0: performance.now(), at: playhead.value };
    if (recording.value) rec.current = { from: playhead.value, points: new Map() };
    if (c.audio?.asset && doc.value?.assets[c.audio.asset]) {
      const el = (audio.current ??= new Audio());
      const url = assetUrl(doc.value.assets[c.audio.asset]);
      if (!el.src.endsWith(url)) el.src = url;
      el.volume = Math.max(0, Math.min(1, c.audio.volume ?? 1));
      const at = playhead.value - (c.audio.offset ?? 0);
      if (at >= 0) {
        el.currentTime = at;
        void el.play().catch(() => {});
      }
    }
  };
  const stop = () => {
    playing.value = false;
    audio.current?.pause();
    finishRecording();
  };
  const finishRecording = () => {
    const rc = rec.current;
    rec.current = null;
    if (!rc || !rc.points.size) return;
    const until = playhead.value;
    changeClip((c) => {
      for (const [ch, pts] of rc.points) {
        if (pts.length < 2) continue;
        const keys = simplify(pts, 0.012);
        const tr = track(c, ch);
        tr.keys = tidy([...tr.keys.filter((k) => k.t < rc.from - 1e-4 || k.t > until + 1e-4), ...keys]);
      }
    });
    toast(`Recorded ${rc.points.size} channel${rc.points.size === 1 ? '' : 's'}`);
  };

  useEffect(() => {
    let raf = 0, lastSend = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const c = currentClip();
      const rg = currentRig();
      if (!rg) return;
      if (playing.value && c && clock.current) {
        let t = clock.current.at + (performance.now() - clock.current.t0) / 1000;
        const el = audio.current;
        if (el && !el.paused && c.audio) t = el.currentTime + (c.audio.offset ?? 0);
        if (t >= c.duration) {
          if (c.loop && !recording.value) {
            clock.current = { t0: performance.now(), at: 0 };
            t = 0;
            if (el && c.audio) {
              el.currentTime = Math.max(0, -(c.audio.offset ?? 0));
              void el.play().catch(() => {});
            }
          } else {
            playhead.value = c.duration;
            stop();
            return;
          }
        }
        playhead.value = t;
        // Game controllers move their channels; while recording, what moves is kept.
        const pads = navigator.getGamepads?.() ?? [];
        const pad = [...pads].find((g) => g);
        const moved: Record<string, number> = {};
        for (const ch of rg.channels) {
          if (ch.input && pad && pad.axes[ch.input.gamepad] !== undefined) {
            const a = pad.axes[ch.input.gamepad] * (ch.input.invert ? -1 : 1);
            moved[ch.id] = Math.max(0, Math.min(1, (a + 1) / 2));
          }
        }
        if (Object.keys(moved).length) pose.value = { ...pose.value, ...moved };
        if (rec.current && recording.value) {
          for (const [id, v] of Object.entries(pose.value)) {
            const pts = rec.current.points.get(id) ?? [];
            pts.push([t, v]);
            rec.current.points.set(id, pts);
          }
        }
      }
      const now = performance.now();
      if (live.value && now - lastSend > 33) {
        lastSend = now;
        sendLive(valuesNow());
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      audio.current?.pause();
    };
  }, []);

  // While Live is on: the hardware's state now and then.
  useEffect(() => {
    if (!live.value) return;
    const tm = setInterval(() => void api('/api/motion').then((x) => (status.value = x)).catch(() => {}), 1500);
    return () => clearInterval(tm);
  }, [live.value]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (k === 'c') copyKeys();
        else if (k === 'v') pasteKeys();
        else return;
        e.preventDefault();
        return;
      }
      if (k === ' ') playing.value ? stop() : play();
      else if (k === 'k') keyNow();
      else if (k === 'delete' || k === 'backspace') deleteSelectedKeys();
      else if (k === 'home') playhead.value = 0;
      else if (k === 'end') playhead.value = currentClip()?.duration ?? 0;
      else if (k === 'arrowleft') playhead.value = Math.max(0, playhead.value - (e.shiftKey ? 1 : 0.02));
      else if (k === 'arrowright') playhead.value = playhead.value + (e.shiftKey ? 1 : 0.02);
      else if (k === 'r') recording.value = !recording.value;
      else if (k === 'escape') {
        pose.value = {};
        selKeys.value = new Set();
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const fit = () => {
    const c = currentClip();
    if (!c) return;
    pxPerSec.value = Math.max(8, (document.querySelector('.mo-dope')?.clientWidth ?? 800) - 190) / Math.max(1, c.duration);
    scrollT.value = 0;
  };
  useEffect(fit, [clip?.id]);

  return (
    <div class="mo-ws">
      <div class="mo-top">
        <select value={r.id} onChange={(e) => {
          rigId.value = e.currentTarget.value;
          clipId.value = '';
          pose.value = {};
        }}>
          {rigs().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <span class="mo-new">
          <button onClick={() => setNewMenu(!newMenu)}>+ New ▾</button>
          {newMenu && (
            <div class="mo-menu" onPointerLeave={() => setNewMenu(false)}>
              <button onClick={() => { setNewMenu(false); newRig('head'); }}>Talking head</button>
              <button onClick={() => { setNewMenu(false); newRig('arm'); }}>Robot arm</button>
              <button onClick={() => { setNewMenu(false); newRig('empty'); }}>Empty figure</button>
            </div>
          )}
        </span>
        <button onClick={() => (inspect.value = { kind: 'rig', id: r.id })}>Figure…</button>
        <span class="mo-sep" />
        <select value={clip?.id ?? ''} onChange={(e) => {
          clipId.value = e.currentTarget.value;
          selKeys.value = new Set();
          playhead.value = 0;
        }}>
          {r.clips.map((c) => <option key={c.id} value={c.id}>{c.name}{r.idle === c.id ? ' (idle)' : ''}</option>)}
        </select>
        <button onClick={() => newClip()}>+ Animation</button>
        <button disabled={!clip} onClick={() => clip && (inspect.value = { kind: 'clip', id: clip.id })}>Animation…</button>
        <span class="mo-sep" />
        <button title="To the start (Home)" onClick={() => (playhead.value = 0)}>⏮</button>
        <button class={playing.value ? 'blue' : ''} title="Play / stop (Space)" onClick={() => (playing.value ? stop() : play())}>{playing.value ? '■' : '▶'}</button>
        <button class={recording.value ? 'danger' : ''} title="Record: while it plays, what you move is kept (R)" onClick={() => (recording.value = !recording.value)}>● Rec</button>
        <span class="mono small mo-time">{playhead.value.toFixed(2)} / {(clip?.duration ?? 0).toFixed(2)} s</span>
        <span class="grow" />
        <button class={live.value ? 'mo-live on' : 'mo-live'} title="Drive the motors as you animate" onClick={() => {
          live.value = !live.value;
          if (!live.value) void motionCommand('stop');
        }}>{live.value ? '● Live' : '○ Live'}</button>
        <button title="Every motor to its home" onClick={() => void motionCommand('home')}>⌂ Home</button>
        <button title="Servos stop holding (no pulses)" onClick={() => {
          live.value = false;
          void motionCommand('relax');
        }}>Relax</button>
        <button onClick={() => setDialog('firmware')}>Board…</button>
        <button onClick={() => setDialog('export')}>Export…</button>
      </div>
      <div class="mo-main">
        <div class="mo-left">
          <Channels rig={r} />
          <Controllers rig={r} />
        </div>
        <div class="mo-centre">
          <FigureView rig={r} />
          <div class="mo-tlbar">
            <button class="small" title="Key the channels moved (or chosen) at the playhead (K)" onClick={() => keyNow()}>◆ Key</button>
            <button class="small" disabled={!selKeys.value.size} title="Delete the chosen keys (Delete)" onClick={deleteSelectedKeys}>Delete keys</button>
            <button class="small" disabled={!clip?.audio?.asset} title="A mouth channel follows the sound" onClick={() => setDialog('lipsync')}>Lip-sync…</button>
            <button class="small" onClick={fit}>Fit</button>
            <span class="grow" />
            <span class="muted small">Double-click a row or the curves to add a key · drag keys · right-click a key for its curve · Ctrl+wheel zooms</span>
          </div>
          <div class="mo-timeline">
            <DopeSheet onSeek={(t) => {
              playhead.value = t;
              if (playing.value && clock.current) {
                clock.current = { t0: performance.now(), at: t };
                const c = currentClip();
                if (audio.current && c?.audio) audio.current.currentTime = Math.max(0, t - (c.audio.offset ?? 0));
              }
            }} />
            <CurveEditor />
          </div>
        </div>
        <div class="mo-side"><Inspector rig={r} /></div>
      </div>
      {dialog === 'firmware' && <FirmwareDialog rig={r} onClose={() => setDialog(null)} />}
      {dialog === 'lipsync' && <LipSyncDialog rig={r} onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportDialog rig={r} onClose={() => setDialog(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- channels and controllers

function Channels(p: { rig: MotionRig }) {
  const vals = valuesNow();
  const add = () => {
    const ctl = p.rig.controllers[0]?.id ?? '';
    const used = new Set(p.rig.channels.map((c) => c.channel));
    let pin = 2;
    while (used.has(pin)) pin++;
    const ch: MotionChannel = { id: newId('CH'), name: `Servo ${p.rig.channels.length + 1}`, color: ['#58a6ff', '#3fb950', '#f85149', '#d29922', '#bc8cff', '#f778ba', '#79c0ff'][p.rig.channels.length % 7], controller: ctl, kind: 'servo', channel: pin, min: 1000, max: 2000, home: 0.5, invert: false, speed: 0 };
    changeRig((r) => void r.channels.push(ch));
    inspect.value = { kind: 'channel', id: ch.id };
  };
  return (
    <div class="mo-panel">
      <div class="mo-head"><b>Channels</b><button class="small" onClick={add}>+ Channel</button></div>
      {p.rig.channels.map((ch) => {
        const v = vals[ch.id] ?? ch.home;
        const chosen = selChannels.value.includes(ch.id);
        const posed = ch.id in pose.value;
        return (
          <div key={ch.id} class={`mo-ch${chosen ? ' on' : ''}`} onClick={(e) => {
            selChannels.value = e.shiftKey ? [...new Set([...selChannels.value, ch.id])] : [ch.id];
            inspect.value = { kind: 'channel', id: ch.id };
          }}>
            <div class="row">
              <span class="mo-dot" style={{ background: ch.color }} />
              <span class="grow mo-name">{ch.name}</span>
              <span class={`mono small ${posed ? 'mo-posed' : 'muted'}`}>{toUnits(ch, v)}{ch.kind === 'servo' ? 'µs' : ''}</span>
            </div>
            <input type="range" min={0} max={1} step={0.001} value={v} onPointerDown={(e) => e.stopPropagation()}
              onInput={(e) => (pose.value = { ...pose.value, [ch.id]: parseFloat(e.currentTarget.value) })} />
          </div>
        );
      })}
      {!p.rig.channels.length && <p class="hint">Add a channel for each motor or output.</p>}
    </div>
  );
}

function Controllers(p: { rig: MotionRig }) {
  const add = () => {
    const c: MotionController = { id: newId('MC'), name: `Controller ${p.rig.controllers.length + 1}`, kind: 'board', port: '', baud: 115200, fqbn: 'arduino:avr:uno' };
    changeRig((r) => void r.controllers.push(c));
    inspect.value = { kind: 'controller', id: c.id };
  };
  const st = status.value?.ports ?? [];
  return (
    <div class="mo-panel">
      <div class="mo-head"><b>Controllers</b><button class="small" onClick={add}>+ Controller</button></div>
      {p.rig.controllers.map((c) => {
        const s = st.find((x) => x.port === c.port);
        return (
          <div key={c.id} class="mo-ctl" onClick={() => (inspect.value = { kind: 'controller', id: c.id })}>
            <span class="grow">{c.name}</span>
            <span class="muted small">{c.kind === 'board' ? 'board' : c.kind === 'maestro' ? 'Maestro' : c.kind === 'dmx' ? `DMX ${c.universe ?? 1}` : 'on screen'}</span>
            {live.value && (c.kind === 'board' || c.kind === 'maestro') && <span class={`mo-led${s?.open ? ' ok' : s?.error ? ' bad' : ''}`} title={s?.error ?? (s?.open ? 'Connected' : 'Not connected')} />}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- the figure

function FigureView(p: { rig: MotionRig }) {
  const host = useRef<HTMLDivElement>(null);
  const rigRef = useRef(p.rig);
  rigRef.current = p.rig;
  const modelKey = `${p.rig.model?.builtin ?? ''}|${p.rig.model?.asset ?? ''}`;
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x10151c);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x303040, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(1, 2, 2);
    scene.add(sun);
    const grid = new THREE.GridHelper(2, 20, 0x30363d, 0x21262d);
    scene.add(grid);
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
    camera.position.set(0.55, 0.45, 0.9);
    let controls: { update(): void; dispose(): void; target: THREE.Vector3 } | null = null;
    import('three/examples/jsm/controls/OrbitControls.js').then(({ OrbitControls }) => {
      const oc = new OrbitControls(camera, renderer.domElement);
      oc.target.set(0, 0.22, 0);
      oc.enableDamping = true;
      controls = oc;
    }).catch(() => {});
    camera.lookAt(0, 0.22, 0);
    let figure: FigurePose | null = null;
    let dead = false;
    const r = rigRef.current;
    const builtin = builtinFigure(r);
    if (builtin) {
      scene.add(builtin);
      figure = new FigurePose(builtin);
      figureNames.value = figure.names();
    } else if (r.model?.asset && doc.value?.assets[r.model.asset]) {
      const a = doc.value.assets[r.model.asset];
      import('../../engine/models').then(({ loadModel }) => loadModel(assetUrl(a), a.name)).then((obj) => {
        if (dead) return;
        // Scaled to about half a metre, standing on the floor.
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const k = 0.5 / Math.max(1e-6, Math.max(size.x, size.y, size.z));
        const holder = new THREE.Group();
        obj.position.sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
        holder.add(obj);
        holder.scale.setScalar(k);
        scene.add(holder);
        figure = new FigurePose(obj);
        figureNames.value = figure.names();
      }).catch((e) => errorToast(e));
    } else figureNames.value = [];
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const w = el.clientWidth, h = el.clientHeight;
      if (renderer.domElement.width !== Math.round(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.round(h * renderer.getPixelRatio())) {
        renderer.setSize(w, h, false);
        camera.aspect = w / Math.max(1, h);
        camera.updateProjectionMatrix();
      }
      figure?.apply(rigRef.current.channels, valuesNow());
      controls?.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      controls?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [modelKey]);
  return (
    <div class="mo-figure" ref={host}>
      {!p.rig.model?.builtin && !p.rig.model?.asset && <div class="mo-nofig">No figure: choose a 3D model or a built-in one in Figure…</div>}
    </div>
  );
}

// ---------------------------------------------------------------- the inspector

const KINDS: [MotionChannelKind, string][] = [['servo', 'Servo'], ['stepper', 'Stepper'], ['pwm', 'PWM (LED, motor speed)'], ['digital', 'On/off'], ['dmx', 'DMX (8-bit)'], ['dmx16', 'DMX (16-bit)']];

function Inspector(p: { rig: MotionRig }) {
  const i = inspect.value;
  if (i?.kind === 'channel') {
    const ch = p.rig.channels.find((c) => c.id === i.id);
    if (ch) return <ChannelPanel rig={p.rig} ch={ch} />;
  }
  if (i?.kind === 'controller') {
    const c = p.rig.controllers.find((x) => x.id === i.id);
    if (c) return <ControllerPanel rig={p.rig} c={c} />;
  }
  if (i?.kind === 'clip') {
    const c = p.rig.clips.find((x) => x.id === i.id);
    if (c) return <ClipPanel rig={p.rig} />;
  }
  if (i?.kind === 'rig') return <RigPanel rig={p.rig} />;
  return (
    <div class="mo-pane">
      <h3>Motion</h3>
      <p class="hint">Move a channel’s slider to pose the figure, then ◆ Key (K) to keep it at the playhead. Space plays; ● Rec keeps what you move while it plays (sliders or a game controller). Live drives the motors as you go.</p>
      <p class="hint">In exhibits, Interact rules play animations (Animatronics actions); an idle animation loops when nothing else plays.</p>
    </div>
  );
}

function ChannelPanel(p: { rig: MotionRig; ch: MotionChannel }) {
  const ch = p.ch;
  const set = (fn: (c: MotionChannel) => void, key = '') => changeRig((r) => {
    const c = r.channels.find((x) => x.id === ch.id);
    if (c) fn(c);
  }, key ? `${ch.id}:${key}` : '');
  const ctl = p.rig.controllers.find((c) => c.id === ch.controller);
  const [raw, setRaw] = useState(ch.kind === 'servo' ? Math.round((ch.min + ch.max) / 2) : ch.min);
  const unit = ch.kind === 'servo' ? 'µs' : ch.kind === 'stepper' ? 'steps' : '';
  const where = ctl?.kind === 'dmx' ? 'DMX address (1–512)' : ctl?.kind === 'maestro' ? 'Maestro channel' : ch.kind === 'stepper' ? 'Step pin' : 'Pin (0–63), or 64 + 16 × board + output for PCA9685';
  const names = [...new Set([...figureNames.value, ...(p.rig.model?.builtin ? BUILTIN_PARTS[p.rig.model.builtin] : [])])];
  return (
    <div class="mo-pane">
      <div class="row"><h3 class="grow">Channel</h3><button class="small danger" onClick={async () => {
        if (!(await confirmBox('Delete channel', `Delete “${ch.name}” and its keys?`, 'Delete', true))) return;
        changeRig((r) => {
          r.channels = r.channels.filter((c) => c.id !== ch.id);
          for (const c of r.clips) c.tracks = c.tracks.filter((t) => t.channel !== ch.id);
        });
        inspect.value = null;
      }}>Delete</button></div>
      <div class="grid2">
        <Field label="Name"><Text value={ch.name} onChange={(v) => set((c) => void (c.name = v))} /></Field>
        <Field label="Colour"><Color value={ch.color} onChange={(v) => set((c) => void (c.color = v))} /></Field>
        <Field label="Controller"><Select value={ch.controller} onChange={(v) => set((c) => void (c.controller = v))} options={p.rig.controllers.map((c) => [c.id, c.name] as [string, string])} /></Field>
        <Field label="Kind"><Select value={ch.kind} onChange={(v) => set((c) => {
          c.kind = v;
          [c.min, c.max] = v === 'servo' ? [1000, 2000] : v === 'stepper' ? [0, 2000] : v === 'dmx16' ? [0, 65535] : v === 'digital' ? [0, 1] : [0, 255];
        })} options={KINDS} /></Field>
      </div>
      <Field label={where}><Num value={ch.channel} min={0} max={512} onChange={(v) => set((c) => void (c.channel = Math.round(v)))} /></Field>
      {ch.kind === 'stepper' && (
        <div class="grid2">
          <Field label="Direction pin"><Num value={ch.dirPin ?? 3} min={0} max={63} onChange={(v) => set((c) => void (c.dirPin = Math.round(v)))} /></Field>
          <Field label="Enable pin (−1 none)"><Num value={ch.enablePin ?? -1} min={-1} max={63} onChange={(v) => set((c) => void (c.enablePin = Math.round(v)))} /></Field>
        </div>
      )}
      <h4>Range</h4>
      <div class="grid2">
        <Field label={`At 0 (${unit || 'value'})`}><Num value={ch.min} min={-100000} max={100000} onChange={(v) => set((c) => void (c.min = v))} /></Field>
        <Field label={`At 1 (${unit || 'value'})`}><Num value={ch.max} min={-100000} max={100000} onChange={(v) => set((c) => void (c.max = v))} /></Field>
      </div>
      {(ch.kind === 'servo' || ch.kind === 'stepper') && (
        <div class="mo-calib">
          <Field label={`Find the ends: ${raw} ${unit} (sent to the motor)`}>
            <Range value={raw} min={ch.kind === 'servo' ? 500 : -5000} max={ch.kind === 'servo' ? 2500 : 5000} step={1} showValue={false} onChange={(v) => {
              setRaw(v);
              void motionCommand('raw', { channel: ch.id, units: v });
            }} />
          </Field>
          <div class="row">
            <button class="small" onClick={() => set((c) => void (c.min = raw))}>This is 0</button>
            <button class="small" onClick={() => set((c) => void (c.max = raw))}>This is 1</button>
            <button class="small" onClick={() => set((c) => void (c.home = Math.max(0, Math.min(1, (raw - c.min) / ((c.max - c.min) || 1)))))}>This is home</button>
          </div>
        </div>
      )}
      <div class="grid2">
        <Field label={`Home ${ch.home.toFixed(2)}`}><Range value={ch.home} min={0} max={1} step={0.01} showValue={false} onChange={(v) => set((c) => void (c.home = v), 'home')} /></Field>
        <Field label={`Speed limit (${unit || 'units'}/s; 0 none)`}><Num value={ch.speed} min={0} max={100000} onChange={(v) => set((c) => void (c.speed = v))} /></Field>
      </div>
      <Check value={ch.invert} onChange={(v) => set((c) => void (c.invert = v))} label="Turns the other way (inverted)" />
      <h4>On the figure</h4>
      <div class="grid2">
        <Field label="Part"><Select value={ch.part?.node ?? ''} onChange={(v) => set((c) => void (c.part = v ? { node: v, motion: c.part?.motion ?? 'rotate', axis: c.part?.axis ?? 'y', from: c.part?.from ?? -30, to: c.part?.to ?? 30 } : undefined))} options={[['', '(none)'], ...names.map((n) => [n, n] as [string, string])]} /></Field>
        {ch.part && <Field label="Moves"><Select value={`${ch.part.motion}:${ch.part.axis}`} onChange={(v) => set((c) => {
          const [m, a] = v.split(':') as ['rotate' | 'slide', 'x' | 'y' | 'z'];
          c.part = { ...c.part!, motion: m, axis: a };
        })} options={[['rotate:x', 'Turns about x (nods)'], ['rotate:y', 'Turns about y (shakes)'], ['rotate:z', 'Turns about z (tilts)'], ['slide:x', 'Slides along x'], ['slide:y', 'Slides along y'], ['slide:z', 'Slides along z']]} /></Field>}
        {ch.part && <Field label={`At 0 (${ch.part.motion === 'rotate' ? '°' : 'mm'})`}><Num value={ch.part.from} min={-3600} max={3600} onChange={(v) => set((c) => void (c.part = { ...c.part!, from: v }))} /></Field>}
        {ch.part && <Field label={`At 1 (${ch.part.motion === 'rotate' ? '°' : 'mm'})`}><Num value={ch.part.to} min={-3600} max={3600} onChange={(v) => set((c) => void (c.part = { ...c.part!, to: v }))} /></Field>}
      </div>
      <h4>Recording</h4>
      <div class="grid2">
        <Field label="From a game controller axis"><Select value={ch.input ? String(ch.input.gamepad) : ''} onChange={(v) => set((c) => void (c.input = v === '' ? undefined : { gamepad: Number(v), invert: c.input?.invert }))} options={[['', '(slider only)'], ['0', 'Left stick ←→'], ['1', 'Left stick ↑↓'], ['2', 'Right stick ←→'], ['3', 'Right stick ↑↓']]} /></Field>
        {ch.input && <Check value={!!ch.input.invert} onChange={(v) => set((c) => void (c.input = { ...c.input!, invert: v || undefined }))} label="The other way" />}
      </div>
    </div>
  );
}

function ControllerPanel(p: { rig: MotionRig; c: MotionController }) {
  const c = p.c;
  const [ports, reload] = usePorts();
  const set = (fn: (x: MotionController) => void) => changeRig((r) => {
    const x = r.controllers.find((y) => y.id === c.id);
    if (x) fn(x);
  });
  const st = status.value?.ports.find((x) => x.port === c.port);
  return (
    <div class="mo-pane">
      <div class="row"><h3 class="grow">Controller</h3><button class="small danger" disabled={p.rig.controllers.length < 2} onClick={() => {
        changeRig((r) => {
          r.controllers = r.controllers.filter((x) => x.id !== c.id);
          for (const ch of r.channels) if (ch.controller === c.id) ch.controller = r.controllers[0]?.id ?? '';
        });
        inspect.value = null;
      }}>Delete</button></div>
      <Field label="Name"><Text value={c.name} onChange={(v) => set((x) => void (x.name = v))} /></Field>
      <Field label="Kind"><Select value={c.kind} onChange={(v) => set((x) => void (x.kind = v))} options={[['board', 'Board with the ExhibitMotion firmware'], ['maestro', 'Pololu Maestro servo controller'], ['dmx', 'DMX universe (Art-Net / sACN)'], ['virtual', 'On screen only']]} /></Field>
      {(c.kind === 'board' || c.kind === 'maestro') && (
        <>
          <Field label="USB port">
            <div class="row">
              <select value={c.port} onChange={(e) => set((x) => void (x.port = e.currentTarget.value))}>
                <option value="">(choose)</option>
                {ports.map((x) => <option key={x.port} value={x.port}>{x.label}</option>)}
                {c.port && !ports.some((x) => x.port === c.port) && <option value={c.port}>{c.port}</option>}
              </select>
              <button class="small" onClick={reload}>↻</button>
            </div>
          </Field>
          <Field label="Or type it"><Text mono value={c.port} onChange={(v) => set((x) => void (x.port = v.trim()))} /></Field>
          <Field label="Speed (baud)"><Select value={String(c.baud)} onChange={(v) => set((x) => void (x.baud = Number(v)))} options={[['9600', '9600'], ['57600', '57600'], ['115200', '115200'], ['230400', '230400'], ['250000', '250000']]} /></Field>
          {live.value && <p class="small">{st?.open ? '● Connected' : st?.error ? `Not connected: ${st.error}` : 'Not connected yet'}</p>}
          {c.kind === 'board' && <Field label="Board (for uploads and exports)"><Select value={c.fqbn ?? 'arduino:avr:uno'} onChange={(v) => set((x) => void (x.fqbn = v))} options={MOTION_BOARDS} /></Field>}
        </>
      )}
      {c.kind === 'dmx' && (
        <div class="grid2">
          <Field label="Universe"><Num value={c.universe ?? 1} min={0} max={32767} onChange={(v) => set((x) => void (x.universe = Math.round(v)))} /></Field>
          <Field label="Protocol"><Select value={c.protocol ?? 'artnet'} onChange={(v) => set((x) => void (x.protocol = v))} options={[['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']]} /></Field>
          <Field label="To (IP; empty: broadcast)"><Text mono value={c.host ?? ''} onChange={(v) => set((x) => void (x.host = v.trim()))} /></Field>
        </div>
      )}
    </div>
  );
}

function ClipPanel(p: { rig: MotionRig }) {
  const clip = currentClip(p.rig)!;
  const sounds = assetsOf('audio');
  return (
    <div class="mo-pane">
      <div class="row"><h3 class="grow">Animation</h3><button class="small danger" disabled={p.rig.clips.length < 2} onClick={async () => {
        if (!(await confirmBox('Delete animation', `Delete “${clip.name}”?`, 'Delete', true))) return;
        changeRig((r) => {
          r.clips = r.clips.filter((c) => c.id !== clip.id);
          if (r.idle === clip.id) delete r.idle;
        });
        clipId.value = '';
        inspect.value = null;
      }}>Delete</button></div>
      <Field label="Name"><Text value={clip.name} onChange={(v) => changeClip((c) => void (c.name = v))} /></Field>
      <div class="grid2">
        <Field label="Length (s)"><Num value={clip.duration} min={0.1} max={3600} step={0.1} onChange={(v) => changeClip((c) => void (c.duration = v))} /></Field>
        <Field label="Repeats"><Check value={clip.loop} onChange={(v) => changeClip((c) => void (c.loop = v))} label="Loops" /></Field>
      </div>
      <Check value={p.rig.idle === clip.id} onChange={(v) => changeRig((r) => void (v ? (r.idle = clip.id) : delete r.idle))} label="Idle: plays (looping) when nothing else does" />
      <h4>Sound</h4>
      <Field label="Plays with it"><Select value={clip.audio?.asset ?? ''} onChange={(v) => changeClip((c) => void (c.audio = v ? { asset: v, offset: c.audio?.offset ?? 0, volume: c.audio?.volume ?? 1 } : undefined))} options={[['', '(none)'], ...sounds.map((a) => [a.id, a.name] as [string, string])]} /></Field>
      {clip.audio && (
        <div class="grid2">
          <Field label="Starts at (s)"><Num value={clip.audio.offset} min={-600} max={600} step={0.05} onChange={(v) => changeClip((c) => void (c.audio = { ...c.audio!, offset: v }))} /></Field>
          <Field label={`Volume ${Math.round(clip.audio.volume * 100)} %`}><Range value={clip.audio.volume} min={0} max={1} step={0.01} showValue={false} onChange={(v) => changeClip((c) => void (c.audio = { ...c.audio!, volume: v }), 'vol')} /></Field>
        </div>
      )}
      <button class="small" onClick={async () => {
        const n = await promptBox('Copy the animation', `${clip.name} (copy)`);
        if (!n) return;
        const copy = JSON.parse(JSON.stringify(clip));
        copy.id = newId('AN');
        copy.name = n;
        changeRig((r) => void r.clips.push(copy));
        clipId.value = copy.id;
      }}>Copy the animation</button>
    </div>
  );
}

function RigPanel(p: { rig: MotionRig }) {
  const models = assetsOf('model');
  const r = p.rig;
  return (
    <div class="mo-pane">
      <div class="row"><h3 class="grow">Figure</h3><button class="small danger" onClick={async () => {
        if (!(await confirmBox('Delete figure', `Delete “${r.name}” with its channels and animations?`, 'Delete', true))) return;
        update((d) => void (d.motions = d.motions?.filter((x) => x.id !== r.id)));
        rigId.value = '';
        inspect.value = null;
      }}>Delete</button></div>
      <Field label="Name"><Text value={r.name} onChange={(v) => changeRig((x) => void (x.name = v))} /></Field>
      <Field label="Seen as"><Select value={r.model?.asset ? `asset:${r.model.asset}` : r.model?.builtin ?? ''} onChange={(v) => changeRig((x) => void (x.model = v.startsWith('asset:') ? { asset: v.slice(6) } : v ? { builtin: v as 'head' | 'arm' } : undefined))}
        options={[['', '(nothing)'], ['head', 'Built-in talking head'], ['arm', 'Built-in robot arm'], ...models.map((a) => [`asset:${a.id}`, a.name] as [string, string])]} /></Field>
      <p class="hint">A model’s named parts (nodes) can be moved by channels: choose them in each channel’s “On the figure”.</p>
      <h4>On the board on its own (export)</h4>
      {(r.triggers ?? []).map((t, i) => (
        <div key={i} class="row">
          <span class="small">Pin</span><Num value={t.pin} min={0} max={63} width={56} onChange={(v) => changeRig((x) => void (x.triggers![i].pin = Math.round(v)))} />
          <span class="small">plays</span>
          <Select value={t.clip} onChange={(v) => changeRig((x) => void (x.triggers![i].clip = v))} options={r.clips.map((c) => [c.id, c.name] as [string, string])} />
          <button class="ghost small" onClick={() => changeRig((x) => void x.triggers!.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button class="small" onClick={() => changeRig((x) => void (x.triggers ??= []).push({ pin: 12, clip: x.clips[0]?.id ?? '' }))}>+ Button (pin to ground) that plays an animation</button>
      <Check value={!!r.player} onChange={(v) => changeRig((x) => void (x.player = v ? { rx: 10, tx: 11 } : undefined))} label="A DFPlayer Mini plays the sounds (SD card from Export)" />
      {r.player && (
        <div class="grid2">
          <Field label="Board pin to the player's TX"><Num value={r.player.rx} min={0} max={63} onChange={(v) => changeRig((x) => void (x.player = { ...x.player!, rx: Math.round(v) }))} /></Field>
          <Field label="Board pin to the player's RX"><Num value={r.player.tx} min={0} max={63} onChange={(v) => changeRig((x) => void (x.player = { ...x.player!, tx: Math.round(v) }))} /></Field>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- dialogs

function FirmwareDialog(p: { rig: MotionRig; onClose: () => void }) {
  const ctl = p.rig.controllers.find((c) => c.kind === 'board');
  const [ports, reload] = usePorts();
  const [port, setPort] = useState(ctl?.port ?? '');
  const [fqbn, setFqbn] = useState(ctl?.fqbn ?? 'arduino:avr:uno');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState('');
  const go = async (standalone: boolean, upload: boolean) => {
    setBusy(true);
    setLog(upload ? 'Building and uploading…' : 'Building…');
    try {
      const out = await api('/api/circuits/flash', { code: motionSketch(standalone ? p.rig : undefined), fqbn, port, action: upload ? 'upload' : 'check', name: 'ExhibitMotion' });
      setLog(`${out.ok ? '✔ Done' : '✘ Failed'}\n${out.command ?? ''}\n${out.stdout ?? ''}\n${out.stderr ?? ''}`);
    } catch (e) {
      setLog(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Board firmware" wide onClose={() => !busy && p.onClose()} actions={<button onClick={p.onClose} disabled={busy}>Close</button>}>
      <p class="hint">Boards are driven with the ExhibitMotion firmware: servos on pins, PCA9685 servo boards (I²C), steppers, PWM and on/off outputs. It is built with Arduino CLI (Circuits → Board tools installs it and the board's core).</p>
      <div class="grid2">
        <Field label="Board"><Select value={fqbn} onChange={setFqbn} options={MOTION_BOARDS} /></Field>
        <Field label="USB port">
          <div class="row">
            <select value={port} onChange={(e) => setPort(e.currentTarget.value)}>
              <option value="">(choose)</option>
              {ports.map((x) => <option key={x.port} value={x.port}>{x.label}</option>)}
            </select>
            <button class="small" onClick={reload}>↻</button>
          </div>
        </Field>
      </div>
      <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
        <button class="primary" disabled={busy || !port} onClick={() => void go(false, true)}>Upload (driven live)</button>
        <button disabled={busy || !port} onClick={() => void go(true, true)}>Upload with the animations (plays on its own)</button>
        <button disabled={busy} onClick={() => void go(true, false)}>Only build (check)</button>
      </div>
      {log && <pre class="mo-log">{log}</pre>}
    </Modal>
  );
}

function LipSyncDialog(p: { rig: MotionRig; onClose: () => void }) {
  const clip = currentClip(p.rig)!;
  const jaw = p.rig.channels.find((c) => /jaw|mouth/i.test(c.name)) ?? p.rig.channels[0];
  const [ch, setCh] = useState(jaw?.id ?? '');
  const [closed, setClosed] = useState(jaw?.home ?? 0);
  const [open, setOpen] = useState(1);
  const [floor, setFloor] = useState(30);
  const [smooth, setSmooth] = useState(0.08);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!clip.audio?.asset || !ch) return;
    setBusy(true);
    try {
      const s = await decodeSound(clip.audio.asset);
      if (!s) throw new Error('The sound could not be read');
      const keys = lipSync(s.samples, s.rate, { floor, closed, open, release: smooth, attack: Math.max(0.01, smooth / 3) }, clip.audio.offset ?? 0);
      const t0 = keys[0]?.t ?? 0, t1 = keys[keys.length - 1]?.t ?? 0;
      changeClip((c) => {
        const tr = track(c, ch);
        tr.keys = tidy([...tr.keys.filter((k) => k.t < t0 - 1e-4 || k.t > t1 + 1e-4), ...keys]);
        c.duration = Math.max(c.duration, Math.ceil(t1 * 10) / 10);
      });
      toast(`${keys.length} keys for the mouth`);
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Lip-sync" onClose={() => !busy && p.onClose()} actions={<><button onClick={p.onClose}>Cancel</button><button class="primary" disabled={busy || !ch} onClick={() => void go()}>Make the keys</button></>}>
      <p class="hint">The mouth opens with the loudness of “{doc.value?.assets[clip.audio?.asset ?? '']?.name}”. Keys of the channel during the sound are replaced.</p>
      <Field label="Mouth channel"><Select value={ch} onChange={setCh} options={p.rig.channels.map((c) => [c.id, c.name] as [string, string])} /></Field>
      <div class="grid2">
        <Field label={`Shut at ${closed.toFixed(2)}`}><Range value={closed} min={0} max={1} step={0.01} showValue={false} onChange={setClosed} /></Field>
        <Field label={`Wide open at ${open.toFixed(2)}`}><Range value={open} min={0} max={1} step={0.01} showValue={false} onChange={setOpen} /></Field>
        <Field label={`Opens for sounds within ${floor} dB of the loudest`}><Range value={floor} min={10} max={60} step={1} showValue={false} onChange={setFloor} /></Field>
        <Field label={`Closes over ${Math.round(smooth * 1000)} ms`}><Range value={smooth} min={0.02} max={0.3} step={0.01} showValue={false} onChange={setSmooth} /></Field>
      </div>
    </Modal>
  );
}

function ExportDialog(p: { rig: MotionRig; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const base = p.rig.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'figure';
  const go = async (what: 'sketch' | 'zip' | 'json') => {
    setBusy(true);
    try {
      if (what === 'sketch') {
        const path = await saveFile('ExhibitMotion.ino', new Blob([motionSketch(p.rig)], { type: 'text/plain' }), [{ name: 'Arduino sketch', ext: ['ino'] }], 'Export the sketch');
        if (path) toast('Exported the sketch');
      } else if (what === 'json') {
        const path = await saveFile(`${base}.motion.json`, new Blob([JSON.stringify(p.rig, null, 1)], { type: 'application/json' }), [{ name: 'Motion', ext: ['json'] }], 'Export the figure');
        if (path) toast('Exported the figure and its animations');
      } else {
        const { default: JSZip } = await import('jszip');
        const zip = new JSZip();
        zip.file('ExhibitMotion/ExhibitMotion.ino', motionSketch(p.rig));
        const lines = [`${p.rig.name}`, '', 'ExhibitMotion/ExhibitMotion.ino: open it in the Arduino IDE (or build it with Arduino CLI) and upload it.'];
        if (p.rig.player) lines.push('sd/: copy what is inside to a FAT32 microSD card for the DFPlayer Mini (the folder must be named mp3). MP3 and WAV sounds play.');
        for (const [i, c] of p.rig.clips.entries()) {
          const a = c.audio?.asset ? doc.value?.assets[c.audio.asset] : null;
          if (!a) continue;
          const ext = a.name.split('.').pop()?.toLowerCase() ?? 'mp3';
          zip.file(`sd/mp3/${String(i + 1).padStart(4, '0')}.${ext}`, await (await fetch(assetUrl(a))).arrayBuffer());
          lines.push(`  ${String(i + 1).padStart(4, '0')}.${ext}: the sound of “${c.name}”`);
        }
        (p.rig.triggers ?? []).forEach((t) => lines.push(`Pin ${t.pin} to ground plays “${p.rig.clips.find((c) => c.id === t.clip)?.name ?? '?'}”.`));
        zip.file('README.txt', lines.join('\n') + '\n');
        const path = await saveFile(`${base}-board.zip`, await zip.generateAsync({ type: 'blob' }), [{ name: 'Zip', ext: ['zip'] }], 'Export for the board');
        if (path) toast('Exported for the board');
      }
      p.onClose();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Export" onClose={() => !busy && p.onClose()} actions={<button onClick={p.onClose} disabled={busy}>Close</button>}>
      <p class="hint">The animations play on the board on their own: buttons start them (Figure…), the idle animation loops, a DFPlayer Mini can play their sounds. The board can still be driven live from here.</p>
      <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
        <button class="primary" disabled={busy} onClick={() => void go('zip')}>Sketch and SD card (.zip)</button>
        <button disabled={busy} onClick={() => void go('sketch')}>Sketch only (.ino)</button>
        <button disabled={busy} onClick={() => void go('json')}>Figure and animations (.json)</button>
      </div>
      <p class="hint">On an Arduino Uno about a thousand keys fit; a Mega or an ESP32 holds many more.</p>
    </Modal>
  );
}
