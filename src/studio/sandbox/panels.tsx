// Sandbox workspace panels: the scene (gravity, air, water, time, sky), visitors (tools, controls, parts tray,
// starting over), the lesson, scripts and graphs; and for what is selected: an object's material, look, motion,
// readings, scripts and actions; a joint (motor, keys, limits, spring, belt); an attachment (thruster, laser,
// tracer, fan, emitter, peg).

import { useEffect, useState } from 'preact/hooks';
import type { SbAttachment, SbControl, SbJoint, SbObject, SbPlot } from '../../shared/model';
import { newId } from '../../shared/model';
import { Check, Color, Field, Num, Range, Select, Tabs, Text } from '../../ui/kit';
import { assetsOf } from '../state';
import { MATERIALS, LAYERS } from '../../engine/sandbox/sim';
import { TOOLS, sbId as newSbId } from '../../engine/sandbox/tools';
import { localOutline, toWorld } from '../../engine/sandbox/geom';
import {
  changeSandbox, commit, current, deleteSelection, designing, editAttachment, editJoint, editObject, editWorld, selAtt, selJoint, selectedObject, selection, sim, simTick,
} from './state';

const deg = (r: number) => Math.round((r * 180) / Math.PI * 10) / 10;
const rad = (d: number) => (d * Math.PI) / 180;

/** Picks a key by pressing it. */
function KeyField(p: { value?: string; onChange: (v: string) => void }) {
  const [wait, setWait] = useState(false);
  useEffect(() => {
    if (!wait) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setWait(false);
      if (e.key === 'Escape') return;
      p.onChange(e.key === 'Backspace' || e.key === 'Delete' ? '' : e.key);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [wait]);
  return (
    <span class="row" style={{ gap: '4px' }}>
      <button class={`small${wait ? ' blue' : ''}`} onClick={() => setWait(!wait)}>{wait ? 'Press a key…' : p.value ? p.value : 'none'}</button>
      {p.value && <button class="ghost small" onClick={() => p.onChange('')}>✕</button>}
    </span>
  );
}

// ---------------------------------------------------------------- the scene

export function ScenePanels() {
  const [tab, setTab] = useState<'scene' | 'visitors' | 'lesson' | 'script' | 'graphs'>('scene');
  return (
    <div>
      <Tabs value={tab} onChange={setTab} tabs={[['scene', 'Scene'], ['visitors', 'Visitors'], ['lesson', 'Lesson'], ['script', 'Script'], ['graphs', 'Graphs']]} />
      <div class="sb-panel">
        {tab === 'scene' && <WorldPanel />}
        {tab === 'visitors' && <VisitorsPanel />}
        {tab === 'lesson' && <LessonPanel />}
        {tab === 'script' && <SceneScript />}
        {tab === 'graphs' && <GraphsPanel />}
      </div>
    </div>
  );
}

function WorldPanel() {
  const s = current()!;
  const w = s.world;
  return (
    <div>
      <div class="grid2">
        <Field label="Gravity (m/s²)"><Num value={w.gravity} min={0} max={100} step={0.1} onChange={(v) => editWorld((x) => void (x.gravity = v))} /></Field>
        <Field label="Gravity points (°)" hint="−90: down"><Num value={w.gravityAngle ?? -90} min={-180} max={180} onChange={(v) => editWorld((x) => void (x.gravityAngle = v))} /></Field>
        <Field label="Air friction"><Num value={w.air} min={0} max={5} step={0.01} onChange={(v) => editWorld((x) => void (x.air = v))} /></Field>
        <Field label="Air density (kg/m²)" hint="Things lighter than this rise (helium balloons)"><Num value={w.airDensity ?? 0.0012} min={0} max={2} step={0.0001} onChange={(v) => editWorld((x) => void (x.airDensity = v))} /></Field>
        <Field label="Wind (m/s)"><Num value={w.wind ?? 0} min={-50} max={50} step={0.5} onChange={(v) => editWorld((x) => void (x.wind = v))} /></Field>
        <Field label="Attraction strength"><Num value={w.attraction ?? 1} min={0} max={1000} step={0.1} onChange={(v) => editWorld((x) => void (x.attraction = v))} /></Field>
        <Field label="Water particle (m)"><Num value={w.waterSize ?? 0.1} min={0.02} max={1} step={0.01} onChange={(v) => editWorld((x) => void (x.waterSize = v))} /></Field>
        <Field label="Water stickiness"><Num value={w.viscosity ?? 0.3} min={0} max={1} step={0.05} onChange={(v) => editWorld((x) => void (x.viscosity = v))} /></Field>
        <Field label="Steps a second"><Num value={w.hz ?? 60} min={10} max={600} onChange={(v) => editWorld((x) => void (x.hz = v))} /></Field>
        <Field label="Time speed"><Num value={w.timeScale ?? 1} min={0} max={10} step={0.05} onChange={(v) => editWorld((x) => void (x.timeScale = v))} /></Field>
      </div>
      <Check value={!!w.topDown} onChange={(v) => editWorld((x) => void (x.topDown = v || undefined))} label="Seen from above" hint="No gravity; things slide on the floor and ride platforms (turntables, conveyor floors)" />
      {w.topDown && <Field label="Floor friction"><Num value={w.floorFriction ?? 0.4} min={0} max={5} step={0.05} onChange={(v) => editWorld((x) => void (x.floorFriction = v))} /></Field>}
      <div class="grid2">
        <Field label="Sky"><Select value={w.sky ?? 'day'} onChange={(v) => editWorld((x) => void (x.sky = v))} options={[['day', 'Day'], ['dusk', 'Dusk'], ['night', 'Night'], ['blueprint', 'Blueprint'], ['plain', 'Plain colour']]} /></Field>
        {w.sky === 'plain' && <Field label="Colour"><Color value={w.background ?? '#0d1117'} onChange={(v) => editWorld((x) => void (x.background = v))} /></Field>}
      </div>
      <Check value={w.grid !== false} onChange={(v) => editWorld((x) => void (x.grid = v))} label="Grid" />
      <p class="hint">Metres, kilograms and seconds. Visitors see the view saved with “Use this view”.</p>
    </div>
  );
}

function VisitorsPanel() {
  const s = current()!;
  const k = s.kiosk ?? { tools: [], autoplay: true, resetAfter: 120, lesson: true, pan: true };
  const setK = (fn: (k: NonNullable<typeof s.kiosk>) => void) => changeSandbox((x) => {
    x.kiosk ??= { tools: [], autoplay: true, resetAfter: 120, lesson: true, pan: true };
    fn(x.kiosk);
  });
  const sel = selectedObject();
  return (
    <div>
      <h4>Tools they get</h4>
      <div class="sb-toolchecks">
        {TOOLS.map((t) => (
          <label key={t.id} class={`sb-toolcheck${k.tools.includes(t.id) ? ' on' : ''}`} title={t.help}>
            <input type="checkbox" checked={k.tools.includes(t.id)} onChange={(e) => setK((x) => void (x.tools = e.currentTarget.checked ? [...x.tools, t.id] : x.tools.filter((y) => y !== t.id)))} />
            <span>{t.icon}</span> {t.label}
          </label>
        ))}
      </div>
      <Check value={k.autoplay !== false} onChange={(v) => setK((x) => void (x.autoplay = v))} label="Runs at once" />
      <Check value={k.lesson !== false} onChange={(v) => setK((x) => void (x.lesson = v))} label="Show the lesson" />
      <Check value={k.pan !== false} onChange={(v) => setK((x) => void (x.pan = v))} label="Two fingers move and zoom" />
      <Field label="Start over after (s without visitors; 0 never)"><Num value={k.resetAfter} min={0} max={3600} onChange={(v) => setK((x) => void (x.resetAfter = v))} /></Field>
      <h4>On-screen controls</h4>
      <ControlsEditor />
      <h4>Parts tray</h4>
      {(k.parts ?? []).map((p, i) => (
        <div key={i} class="row" style={{ gap: '6px' }}>
          <span class="grow">{p.name || p.kind}</span>
          <button class="ghost small" title="Remove" onClick={() => setK((x) => void x.parts?.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button disabled={!sel || sel.kind === 'plane' || sel.kind === 'water'} onClick={() => sel && setK((x) => void (x.parts ??= []).push({ ...JSON.parse(JSON.stringify(sel)), id: newSbId('part'), x: 0, y: 0, vx: 0, vy: 0, spin: 0 }))}>+ Add the selected thing</button>
      <p class="hint">Visitors drag parts from the tray into the sandbox.</p>
    </div>
  );
}

/** Things a control can work: motors, thrusters, fans, emitters, driven things, the world. */
function controlTargets(): [string, string][] {
  const s = current()!;
  const out: [string, string][] = [['world', 'The world (gravity, wind)']];
  const name = (id: string) => s.objects.find((o) => o.id === id)?.name || s.objects.find((o) => o.id === id)?.kind || 'background';
  for (const j of s.joints) if (j.kind === 'hinge') out.push([j.id, `Axle of ${name(j.a)}`]);
  for (const a of s.attachments) if (['thruster', 'fan', 'emitter'].includes(a.kind)) out.push([a.id, `${a.kind[0].toUpperCase()}${a.kind.slice(1)} on ${a.on ? name(a.on) : 'background'}`]);
  for (const o of s.objects) if (o.drive) out.push([o.id, `${o.name || o.kind} (${o.drive.kind})`]);
  return out;
}

function ControlsEditor() {
  const s = current()!;
  const list = s.kiosk?.controls ?? [];
  const set = (i: number, fn: (c: SbControl) => void) => changeSandbox((x) => {
    const c = x.kiosk?.controls?.[i];
    if (c) fn(c);
  });
  const targets = controlTargets();
  return (
    <div>
      {list.map((c, i) => (
        <div key={c.id} class="sb-control">
          <div class="row" style={{ gap: '6px' }}>
            <Select value={c.kind} onChange={(v) => set(i, (x) => void (x.kind = v))} options={[['button', 'Button (while held)'], ['switch', 'Switch'], ['slider', 'Slider']]} />
            <Text value={c.label} onChange={(v) => set(i, (x) => void (x.label = v))} />
            <button class="ghost small" title="Remove" onClick={() => changeSandbox((x) => void x.kiosk?.controls?.splice(i, 1))}>✕</button>
          </div>
          <Select value={c.target} onChange={(v) => set(i, (x) => void (x.target = v))} options={[['', '(choose what it works)'], ...targets]} />
          {c.kind === 'slider' ? (
            <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <Select value={c.what ?? 'speed'} onChange={(v) => set(i, (x) => void (x.what = v))} options={[['speed', 'Speed'], ['force', 'Force / air'], ['amplitude', 'Shake size'], ['frequency', 'Shakes a second'], ['rate', 'Things a second'], ['gravity', 'Gravity'], ['wind', 'Wind']]} />
              <label class="small">from <Num value={c.min ?? 0} width={60} onChange={(v) => set(i, (x) => void (x.min = v))} /></label>
              <label class="small">to <Num value={c.max ?? 1} width={60} onChange={(v) => set(i, (x) => void (x.max = v))} /></label>
              <label class="small">start <Num value={c.value ?? c.min ?? 0} width={60} onChange={(v) => set(i, (x) => void (x.value = v))} /></label>
            </div>
          ) : (
            <div class="row" style={{ gap: '8px' }}>
              {c.kind === 'switch' && <Check value={!!c.value} onChange={(v) => set(i, (x) => void (x.value = v ? 1 : 0))} label="On at the start" />}
              <Check value={!!c.reverse} onChange={(v) => set(i, (x) => void (x.reverse = v || undefined))} label="Turns the other way" />
            </div>
          )}
          <Field label="Colour"><Color value={c.color ?? '#1f6feb'} onChange={(v) => set(i, (x) => void (x.color = v))} /></Field>
        </div>
      ))}
      <button onClick={() => changeSandbox((x) => {
        x.kiosk ??= { tools: [], autoplay: true, resetAfter: 120, lesson: true, pan: true };
        (x.kiosk.controls ??= []).push({ id: newId('K'), kind: 'button', label: 'Go', target: targets[1]?.[0] ?? 'world' });
      })}>+ Control</button>
    </div>
  );
}

function LessonPanel() {
  const s = current()!;
  const l = s.lesson ?? { title: '', steps: [] };
  const setL = (fn: (l: NonNullable<typeof s.lesson>) => void) => changeSandbox((x) => {
    x.lesson ??= { title: 'Try this', steps: [] };
    fn(x.lesson);
  });
  return (
    <div>
      <Field label="Title"><Text value={l.title} onChange={(v) => setL((x) => void (x.title = v))} /></Field>
      {l.steps.map((st, i) => (
        <div key={i} class="sb-step">
          <div class="row" style={{ gap: '6px' }}>
            <b>{i + 1}</b>
            <Text value={st.title} onChange={(v) => setL((x) => void (x.steps[i].title = v))} />
            <button class="ghost small" disabled={i === 0} onClick={() => setL((x) => void x.steps.splice(i - 1, 0, x.steps.splice(i, 1)[0]))}>↑</button>
            <button class="ghost small" onClick={() => setL((x) => void x.steps.splice(i, 1))}>✕</button>
          </div>
          <textarea class="sb-text" value={st.text} onInput={(e) => setL((x) => void (x.steps[i].text = e.currentTarget.value))} onKeyDown={(e) => e.stopPropagation()} />
          <Field label="Done when (JavaScript, with world)" hint={'e.g. world.find("Ball").y > 5'}><Text mono value={st.check ?? ''} onChange={(v) => setL((x) => void (x.steps[i].check = v.trim() || undefined))} /></Field>
        </div>
      ))}
      <button onClick={() => setL((x) => void x.steps.push({ title: `Step ${x.steps.length + 1}`, text: '' }))}>+ Step</button>
    </div>
  );
}

function SceneScript() {
  const s = current()!;
  return (
    <div>
      <textarea class="sb-code" spellcheck={false} value={s.script ?? ''} placeholder={'function onStart(world) {}\nfunction postStep(world, dt) {}\nfunction onKey(world, e) {}'} onInput={(e) => changeSandbox((x) => void (x.script = e.currentTarget.value || undefined), 'script')} onKeyDown={(e) => e.stopPropagation()} />
      <p class="hint"><code>world</code>: time, gravity, wind, keyDown(key), find(name), objects(), add(&#123; kind, x, y, radius … &#125;), print(…), water. Things: x, y, angle, vx, vy, spin, mass, color, text, push(ix, iy), force(fx, fy), setVelocity, remove(), clone(dx, dy). <code>exhibit</code> (in exhibits): get(name), set(name, value), emit(event, value).</p>
      <ScriptOutput />
    </div>
  );
}

function ScriptOutput() {
  const s = sim.current;
  void simTick.value;
  if (!s?.output.length) return null;
  return <pre class="sb-out">{s.output.slice(-12).join('\n')}</pre>;
}

const WHATS: [SbPlot['what'], string][] = [['speed', 'Speed (m/s)'], ['x', 'x (m)'], ['y', 'Height y (m)'], ['vx', 'Speed across (m/s)'], ['vy', 'Speed up (m/s)'], ['angle', 'Angle (°)'], ['spin', 'Spin (rad/s)'], ['kinetic', 'Moving energy (J)'], ['potential', 'Height energy (J)'], ['energy', 'Total energy (J)']];

function GraphsPanel() {
  const s = current()!;
  const plots = s.plots ?? [];
  const objs: [string, string][] = s.objects.filter((o) => !['plane', 'water', 'chain'].includes(o.kind)).map((o) => [o.id, o.name || `${o.kind} ${o.id.slice(-4)}`]);
  return (
    <div>
      {plots.map((p, i) => (
        <div key={p.id} class="row" style={{ gap: '6px', marginBottom: '4px' }}>
          <Select value={p.obj} onChange={(v) => changeSandbox((x) => void (x.plots![i].obj = v))} options={objs} />
          <Select value={p.what} onChange={(v) => changeSandbox((x) => void (x.plots![i].what = v))} options={WHATS} />
          <input type="color" value={p.color} onInput={(e) => changeSandbox((x) => void (x.plots![i].color = e.currentTarget.value))} />
          <button class="ghost small" onClick={() => changeSandbox((x) => void x.plots!.splice(i, 1))}>✕</button>
        </div>
      ))}
      <button disabled={!objs.length} onClick={() => changeSandbox((x) => void (x.plots ??= []).push({ id: newId('G'), obj: selection.value[0] ?? objs[0][0], what: 'speed', color: '#58a6ff' }))}>+ Graph</button>
      <p class="hint">Graphs show while it runs, over the last minute.</p>
    </div>
  );
}

// ---------------------------------------------------------------- an object

export function ObjectPanels(p: { o: SbObject }) {
  const [tab, setTab] = useState<'material' | 'look' | 'motion' | 'info' | 'script' | 'actions'>('material');
  return (
    <div>
      <div class="sb-objhead"><b>{p.o.name || p.o.kind}</b> <span class="muted small">{p.o.kind}{designing() ? '' : ' · in the run'}</span></div>
      <Tabs value={tab} onChange={setTab} tabs={[['material', 'Material'], ['look', 'Look'], ['motion', 'Motion'], ['info', 'Info'], ['script', 'Script'], ['actions', 'Actions']]} />
      <div class="sb-panel">
        {tab === 'material' && <MaterialPanel o={p.o} />}
        {tab === 'look' && <LookPanel o={p.o} />}
        {tab === 'motion' && <MotionPanel o={p.o} />}
        {tab === 'info' && <InfoPanel o={p.o} />}
        {tab === 'script' && <ObjectScripts o={p.o} />}
        {tab === 'actions' && <ActionsPanel o={p.o} />}
      </div>
    </div>
  );
}

function MaterialPanel(p: { o: SbObject }) {
  const o = p.o;
  const set = (fn: (x: SbObject) => void, key = '') => editObject(o.id, fn, key ? `${o.id}:${key}` : '');
  return (
    <div>
      <div class="sb-materials">
        {Object.entries(MATERIALS).map(([name, m]) => (
          <button key={name} class="small" style={{ borderColor: m.color ?? undefined }} onClick={() => set((x) => {
            Object.assign(x, { refraction: undefined, reflective: undefined, opacity: undefined }, m);
            if (name === 'Default') x.color = o.color;
          })}>{name}</button>
        ))}
      </div>
      <Field label={`Density ${o.density} kg/m²`} hint="Water is 1"><Num value={o.density} min={0.0001} max={100} step={0.1} onChange={(v) => set((x) => void (x.density = v))} /></Field>
      <Field label={`Friction ${o.friction.toFixed(2)}`}><Range value={o.friction} min={0} max={2} step={0.01} onChange={(v) => set((x) => void (x.friction = v), 'friction')} /></Field>
      <Field label={`Bounciness ${o.restitution.toFixed(2)}`}><Range value={o.restitution} min={0} max={1.2} step={0.01} onChange={(v) => set((x) => void (x.restitution = v), 'bounce')} /></Field>
      <Field label="Refraction (light passes; 0: opaque)" hint="Glass 1.5, water 1.33"><Num value={o.refraction ?? 0} min={0} max={4} step={0.01} onChange={(v) => set((x) => void (x.refraction = v || undefined))} /></Field>
      <Check value={!!o.reflective} onChange={(v) => set((x) => void (x.reflective = v || undefined))} label="Mirror (lasers bounce off)" />
      <Field label="Attraction" hint="Things with attraction pull each other; negative pushes"><Num value={o.attraction ?? 0} min={-1000} max={1000} step={0.1} onChange={(v) => set((x) => void (x.attraction = v || undefined))} /></Field>
      <Field label="Collision layers" hint="Things that share a layer collide">
        <div class="sb-layers">
          {LAYERS.split('').map((L) => {
            const on = (o.layers ?? 'A').includes(L);
            return <button key={L} class={`small${on ? ' blue' : ''}`} onClick={() => set((x) => void (x.layers = on ? (x.layers ?? 'A').replace(L, '') : `${x.layers ?? ''}${L}`.split('').sort().join('')))}>{L}</button>;
          })}
        </div>
      </Field>
      <Check value={!!o.sensor} onChange={(v) => set((x) => void (x.sensor = v || undefined))} label="Ghost (touches, does not push)" />
      <Check value={!!o.killer} onChange={(v) => set((x) => void (x.killer = v || undefined))} label="Killer (removes what touches it)" />
      <Check value={!!o.immortal} onChange={(v) => set((x) => void (x.immortal = v || undefined))} label="Immortal (killers do not remove it)" />
    </div>
  );
}

function LookPanel(p: { o: SbObject }) {
  const o = p.o;
  const set = (fn: (x: SbObject) => void, key = '') => editObject(o.id, fn, key ? `${o.id}:${key}` : '');
  const pics = assetsOf('image');
  const sounds = assetsOf('audio');
  return (
    <div>
      <Field label="Colour"><Color value={o.color} onChange={(v) => set((x) => void (x.color = v), 'color')} /></Field>
      <Field label="Outline"><Color value={o.outline ?? ''} allowNone onChange={(v) => set((x) => void (x.outline = v || undefined), 'outline')} /></Field>
      <Field label={`Opacity ${Math.round((o.opacity ?? 1) * 100)} %`}><Range value={o.opacity ?? 1} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.opacity = v), 'opacity')} /></Field>
      <Field label="Picture on it"><Select value={o.texture ?? ''} onChange={(v) => set((x) => void (x.texture = v || undefined))} options={[['', '(none)'], ...pics.map((a) => [a.id, a.name] as [string, string])]} /></Field>
      <Field label="Text"><Text value={o.text ?? ''} onChange={(v) => set((x) => void (x.text = v || undefined))} /></Field>
      <Field label="Text size (m)"><Num value={o.textSize ?? 0.3} min={0.05} max={10} step={0.05} onChange={(v) => set((x) => void (x.textSize = v))} /></Field>
      <Field label="Sound when hit"><Select value={o.sound ?? ''} onChange={(v) => set((x) => void (x.sound = v || undefined))} options={[['', '(none)'], ...sounds.map((a) => [a.id, a.name] as [string, string])]} /></Field>
      <Field label="Name"><Text value={o.name ?? ''} onChange={(v) => set((x) => void (x.name = v || undefined))} /></Field>
    </div>
  );
}

function MotionPanel(p: { o: SbObject }) {
  const o = p.o;
  const set = (fn: (x: SbObject) => void, key = '') => editObject(o.id, fn, key ? `${o.id}:${key}` : '');
  const d = o.drive;
  return (
    <div>
      <div class="grid2">
        <Field label="x (m)"><Num value={o.x} step={0.05} onChange={(v) => set((x) => void (x.x = v))} /></Field>
        <Field label="y (m)"><Num value={o.y} step={0.05} onChange={(v) => set((x) => void (x.y = v))} /></Field>
        <Field label="Angle (°)"><Num value={deg(o.angle)} step={1} onChange={(v) => set((x) => void (x.angle = rad(v)))} /></Field>
        {(o.kind === 'circle' || o.kind === 'gear') && <Field label="Radius (m)"><Num value={o.radius ?? 0.5} min={0.01} max={100} step={0.05} onChange={(v) => set((x) => void (x.radius = v))} /></Field>}
        {o.kind === 'gear' && <Field label="Teeth"><Num value={o.teeth ?? 16} min={4} max={200} onChange={(v) => set((x) => void (x.teeth = v))} /></Field>}
        {o.kind === 'box' && <Field label="Width (m)"><Num value={o.w ?? 1} min={0.01} max={1000} step={0.05} onChange={(v) => set((x) => void (x.w = v))} /></Field>}
        {o.kind === 'box' && <Field label="Height (m)"><Num value={o.h ?? 1} min={0.01} max={1000} step={0.05} onChange={(v) => set((x) => void (x.h = v))} /></Field>}
        {o.kind === 'chain' && <Field label="Link (m)"><Num value={o.link ?? 0.25} min={0.03} max={5} step={0.01} onChange={(v) => set((x) => void (x.link = v))} /></Field>}
      </div>
      <Check value={!!o.fixed} onChange={(v) => set((x) => void (x.fixed = v || undefined))} label="Glued to the background" />
      <Check value={!!o.noRotate} onChange={(v) => set((x) => void (x.noRotate = v || undefined))} label="Does not turn" />
      <h4>Starting speed</h4>
      <div class="grid2">
        <Field label="Across (m/s)"><Num value={o.vx ?? 0} step={0.1} onChange={(v) => set((x) => void (x.vx = v))} /></Field>
        <Field label="Up (m/s)"><Num value={o.vy ?? 0} step={0.1} onChange={(v) => set((x) => void (x.vy = v))} /></Field>
        <Field label="Spin (rad/s)"><Num value={o.spin ?? 0} step={0.1} onChange={(v) => set((x) => void (x.spin = v))} /></Field>
      </div>
      <h4>Moves by itself</h4>
      <Select value={d?.kind ?? ''} onChange={(v) => set((x) => void (x.drive = v ? { kind: v as NonNullable<SbObject['drive']>['kind'], speed: v === 'spin' ? 10 : 1, amplitude: 0.1, frequency: 2, axis: 0 } : undefined))} options={[['', 'No'], ['spin', 'Spins'], ['shake', 'Shakes'], ['slide', 'Slides'], ['conveyor', 'Conveyor surface']]} />
      {d && (
        <div class="grid2">
          {d.kind !== 'shake' && <Field label={d.kind === 'spin' ? 'Speed (rev/min)' : 'Speed (m/s)'}><Num value={d.speed ?? 1} step={0.5} onChange={(v) => set((x) => void (x.drive = { ...x.drive!, speed: v }))} /></Field>}
          {d.kind === 'shake' && <Field label="Size (m)"><Num value={d.amplitude ?? 0.1} min={0} max={10} step={0.01} onChange={(v) => set((x) => void (x.drive = { ...x.drive!, amplitude: v }))} /></Field>}
          {d.kind === 'shake' && <Field label="Shakes a second"><Num value={d.frequency ?? 2} min={0} max={50} step={0.1} onChange={(v) => set((x) => void (x.drive = { ...x.drive!, frequency: v }))} /></Field>}
          {(d.kind === 'shake' || d.kind === 'slide') && <Field label="Direction (°)"><Num value={d.axis ?? 0} min={-180} max={180} onChange={(v) => set((x) => void (x.drive = { ...x.drive!, axis: v }))} /></Field>}
        </div>
      )}
      <Check value={!!o.platform} onChange={(v) => set((x) => void (x.platform = v || undefined))} label="Platform (seen from above: things ride on it)" />
      <Field label="Wing lift" hint="0 none; about 1 for a flat wing (its nose points along +x)"><Num value={o.aero ?? 0} min={0} max={5} step={0.1} onChange={(v) => set((x) => void (x.aero = v || undefined))} /></Field>
    </div>
  );
}

function InfoPanel(p: { o: SbObject }) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);
  const s = sim.current;
  const info = s?.info(p.o.id);
  if (!s || !info) return <p class="hint">—</p>;
  const q = (what: SbPlot['what']) => s.quantity({ obj: p.o.id, what });
  const row = (k: string, v: string) => <tr><td class="muted">{k}</td><td class="mono">{v}</td></tr>;
  const t = s.transformOf(p.o.id);
  return (
    <table class="sb-info">
      <tbody>
        {row('Mass', `${info.mass.toFixed(3)} kg`)}
        {row('Area', `${info.area.toFixed(3)} m²`)}
        {t && row('Position', `${t.x.toFixed(2)}, ${t.y.toFixed(2)} m`)}
        {t && row('Angle', `${deg(t.angle).toFixed(1)}°`)}
        {row('Speed', `${info.speed.toFixed(2)} m/s`)}
        {row('Velocity', `${info.vx.toFixed(2)}, ${info.vy.toFixed(2)} m/s`)}
        {row('Spin', `${info.spin.toFixed(2)} rad/s`)}
        {row('Momentum', `${(info.mass * info.speed).toFixed(2)} kg·m/s`)}
        {row('Moving energy', `${(q('kinetic') ?? 0).toFixed(2)} J`)}
        {row('Height energy', `${(q('potential') ?? 0).toFixed(2)} J`)}
      </tbody>
    </table>
  );
}

const EVENTS: [keyof NonNullable<SbObject['scripts']>, string, string][] = [
  ['onSpawn', 'When it appears', 'e: {}'],
  ['onCollide', 'When it touches something', 'e: { other, impulse, at }'],
  ['onClick', 'When it is clicked or tapped', 'e: { at }'],
  ['onKey', 'When a key is pressed or let go', 'e: { key, down }'],
  ['postStep', 'After every step', 'e: { dt }'],
  ['onLaserHit', 'When a laser hits it', 'e: { laser, at, power }'],
];

function ObjectScripts(p: { o: SbObject }) {
  const o = p.o;
  const [which, setWhich] = useState<(typeof EVENTS)[number][0]>('onCollide');
  const ev = EVENTS.find((e) => e[0] === which)!;
  return (
    <div>
      <Select value={which} onChange={setWhich} options={EVENTS.map(([k, l]) => [k, `${l}${o.scripts?.[k] ? ' ●' : ''}`] as [typeof which, string])} />
      <textarea class="sb-code" spellcheck={false} value={o.scripts?.[which] ?? ''} placeholder={'// self, world, e, exhibit\nself.color = "#ff0000";'} onInput={(e) => editObject(o.id, (x) => {
        x.scripts ??= {};
        const v = e.currentTarget.value;
        if (v.trim()) x.scripts[which] = v;
        else delete x.scripts[which];
      }, `${o.id}:script:${which}`)} onKeyDown={(e) => e.stopPropagation()} />
      <p class="hint"><code>{ev[2]}</code> · <code>self</code> is this thing (x, y, vx, vy, color, text, push(), remove(), clone() …); <code>world</code> the scene.</p>
    </div>
  );
}

function ActionsPanel(p: { o: SbObject }) {
  const o = p.o;
  const s = sim.current;
  const t = s?.transformOf(o.id);
  const act = (fn: () => void) => {
    fn();
    commit();
    simTick.value++;
  };
  return (
    <div class="sb-actions">
      <button onClick={() => editObject(o.id, (x) => void (x.fixed = !x.fixed))}>{o.fixed ? 'Unglue from the background' : 'Glue to the background'}</button>
      <button disabled={!['circle', 'box', 'polygon', 'gear'].includes(o.kind)} onClick={() => act(() => {
        const id = s?.liquify(o.id);
        if (id) selection.value = [id];
      })}>Turn into water</button>
      <button disabled={o.kind !== 'polygon'} onClick={() => editObject(o.id, (x) => void (x.points = x.points?.map((q) => [-q[0], q[1]] as [number, number]).reverse()))}>Mirror</button>
      <button onClick={() => act(() => {
        if (!s) return;
        const c: SbObject = JSON.parse(JSON.stringify(s.objects().find((x) => x.id === o.id)));
        c.id = newSbId('O');
        c.x += 0.5;
        c.y += 0.5;
        s.add(c);
        selection.value = [c.id];
      })}>Duplicate</button>
      <button onClick={() => changeSandbox((x) => {
        const i = x.objects.findIndex((y) => y.id === o.id);
        if (i >= 0) x.objects.push(x.objects.splice(i, 1)[0]);
      })}>Bring to front</button>
      <button onClick={() => changeSandbox((x) => {
        const i = x.objects.findIndex((y) => y.id === o.id);
        if (i >= 0) x.objects.splice(x.objects[0]?.kind === 'plane' ? 1 : 0, 0, x.objects.splice(i, 1)[0]);
      })}>Send to back</button>
      <button disabled={!t} onClick={() => act(() => s?.addAttachment({ id: newSbId('R'), kind: 'tracer', on: o.id, at: [0, 0], angle: 0, color: '#ffd33d', size: 3, fade: 5 }))}>Add a tracer</button>
      <button disabled={!t} onClick={() => changeSandbox((x) => void (x.plots ??= []).push({ id: newId('G'), obj: o.id, what: 'speed', color: '#58a6ff' }))}>Graph its speed</button>
      <button disabled={!t || o.kind === 'plane'} onClick={() => act(() => {
        if (!s || !t) return;
        const tpl: SbObject = JSON.parse(JSON.stringify(s.objects().find((x) => x.id === o.id)));
        tpl.vx = tpl.vy = tpl.spin = 0;
        const top = Math.max(...localOutline(o, 16).map((q) => toWorld(t, q)[1]));
        s.addAttachment({ id: newSbId('E'), kind: 'emitter', on: '', at: [t.x, top + 1.5], angle: -Math.PI / 2, rate: 1, speed: 0.5, template: tpl, max: 20, life: 60 });
      })}>Drop copies of it (emitter)</button>
      <button class="danger" onClick={() => {
        selection.value = [o.id];
        deleteSelection();
      }}>Delete</button>
    </div>
  );
}

// ---------------------------------------------------------------- joints and attachments

export function JointPanel(p: { j: SbJoint }) {
  const j = p.j;
  const set = (fn: (x: SbJoint) => void, key = '') => editJoint(j.id, fn, key ? `${j.id}:${key}` : '');
  const s = current()!;
  const axles = s.joints.filter((x) => x.kind === 'hinge' && !x.b && x.id !== j.id);
  return (
    <div class="sb-panel">
      <div class="sb-objhead"><b>{j.kind === 'hinge' ? 'Axle' : j.kind === 'fixate' ? 'Glue' : j.kind === 'spring' ? 'Spring' : 'Belt'}</b></div>
      {j.kind === 'hinge' && (
        <>
          <Check value={!!j.motor} onChange={(v) => set((x) => void (x.motor = v || undefined))} label="Motor" />
          <div class="grid2">
            <Field label="Speed (rev/min)"><Num value={j.speed ?? 30} min={-10000} max={10000} onChange={(v) => set((x) => void (x.speed = v))} /></Field>
            <Field label="Strength (N·m)"><Num value={j.torque ?? 1000} min={0} max={1e7} onChange={(v) => set((x) => void (x.torque = v))} /></Field>
          </div>
          <Check value={!!j.reverse} onChange={(v) => set((x) => void (x.reverse = v || undefined))} label="Other way" />
          <h4>Keys that drive it</h4>
          <div class="grid2">
            <Field label="Anticlockwise"><KeyField value={j.keys?.ccw} onChange={(v) => set((x) => void (x.keys = { ...x.keys, ccw: v || undefined }))} /></Field>
            <Field label="Clockwise"><KeyField value={j.keys?.cw} onChange={(v) => set((x) => void (x.keys = { ...x.keys, cw: v || undefined }))} /></Field>
            <Field label="Brake"><KeyField value={j.keys?.brake} onChange={(v) => set((x) => void (x.keys = { ...x.keys, brake: v || undefined }))} /></Field>
          </div>
          <Check value={!!j.limits} onChange={(v) => set((x) => void (x.limits = v ? [-45, 45] : undefined))} label="Turns only so far" />
          {j.limits && (
            <div class="grid2">
              <Field label="From (°)"><Num value={j.limits[0]} min={-360} max={360} onChange={(v) => set((x) => void (x.limits = [v, x.limits![1]]))} /></Field>
              <Field label="To (°)"><Num value={j.limits[1]} min={-360} max={360} onChange={(v) => set((x) => void (x.limits = [x.limits![0], v]))} /></Field>
            </div>
          )}
          {!j.b && axles.length > 0 && (
            <Field label="Belt to another axle">
              <Select value="" onChange={(v) => v && changeSandbox((x) => void x.joints.push({ id: newSbId('J'), kind: 'belt', a: j.a, b: x.joints.find((y) => y.id === v)!.a, pa: [0, 0], pb: [0, 0], ja: j.id, jb: v }))} options={[['', '(choose)'], ...axles.map((x) => [x.id, s.objects.find((o) => o.id === x.a)?.name || x.a] as [string, string])]} />
            </Field>
          )}
        </>
      )}
      {j.kind === 'spring' && (
        <>
          <Field label="Stiffness (N/m)"><Num value={j.k ?? 50} min={0.01} max={1e6} onChange={(v) => set((x) => void (x.k = v))} /></Field>
          <Field label={`Damping ${(j.damping ?? 0.1).toFixed(2)}`}><Range value={j.damping ?? 0.1} min={0} max={1} step={0.01} onChange={(v) => set((x) => void (x.damping = v), 'damp')} /></Field>
          <Field label="Rest length (m; 0: as drawn)"><Num value={j.length ?? 0} min={0} max={1000} step={0.05} onChange={(v) => set((x) => void (x.length = v || undefined))} /></Field>
        </>
      )}
      {j.kind === 'belt' && <Check value={!!j.crossed} onChange={(v) => set((x) => void (x.crossed = v || undefined))} label="Crossed (turns the other way)" />}
      {(j.kind === 'spring' || j.kind === 'belt') && <Field label="Colour"><Color value={j.color ?? '#d0d7de'} onChange={(v) => set((x) => void (x.color = v))} /></Field>}
      <button class="danger" onClick={deleteSelection}>Delete</button>
    </div>
  );
}

export function AttachmentPanel(p: { a: SbAttachment }) {
  const a = p.a;
  const set = (fn: (x: SbAttachment) => void, key = '') => editAttachment(a.id, fn, key ? `${a.id}:${key}` : '');
  const sel = selectedObject();
  const names: Record<string, string> = { thruster: 'Thruster', laser: 'Laser pen', tracer: 'Tracer', fan: 'Fan', emitter: 'Emitter', peg: 'Peg' };
  return (
    <div class="sb-panel">
      <div class="sb-objhead"><b>{names[a.kind]}</b> <span class="muted small">{a.on ? 'on a thing' : 'on the background'}</span></div>
      {a.kind !== 'peg' && a.kind !== 'tracer' && <Field label="Points (°)"><Num value={deg(a.angle)} min={-360} max={360} onChange={(v) => set((x) => void (x.angle = rad(v)))} /></Field>}
      {(a.kind === 'thruster' || a.kind === 'fan') && (
        <>
          <Field label={a.kind === 'fan' ? 'Air speed (m/s)' : 'Force (N)'}><Num value={a.force ?? (a.kind === 'fan' ? 5 : 20)} min={0} max={1e6} step={0.5} onChange={(v) => set((x) => void (x.force = v))} /></Field>
          <Field label="Key that works it (none: always on)"><KeyField value={a.keys} onChange={(v) => set((x) => void (x.keys = v || undefined))} /></Field>
        </>
      )}
      {a.kind === 'fan' && (
        <div class="grid2">
          <Field label="Reach (m)"><Num value={a.reach ?? 4} min={0.1} max={100} step={0.1} onChange={(v) => set((x) => void (x.reach = v))} /></Field>
          <Field label="Width (m)"><Num value={a.spread ?? 0.8} min={0.05} max={100} step={0.05} onChange={(v) => set((x) => void (x.spread = v))} /></Field>
        </div>
      )}
      {a.kind === 'laser' && (
        <>
          <Field label="Colour"><Color value={a.color ?? '#ff3030'} onChange={(v) => set((x) => void (x.color = v))} /></Field>
          <div class="grid2">
            <Field label="Beam width (px)"><Num value={a.width ?? 3} min={1} max={40} onChange={(v) => set((x) => void (x.width = v))} /></Field>
            <Field label="Reach (m)"><Num value={a.reach ?? 100} min={1} max={10000} onChange={(v) => set((x) => void (x.reach = v))} /></Field>
          </div>
        </>
      )}
      {a.kind === 'tracer' && (
        <>
          <Field label="Colour"><Color value={a.color ?? '#ffd33d'} onChange={(v) => set((x) => void (x.color = v))} /></Field>
          <div class="grid2">
            <Field label="Size (px)"><Num value={a.size ?? 3} min={1} max={40} onChange={(v) => set((x) => void (x.size = v))} /></Field>
            <Field label="Marks stay (s)"><Num value={a.fade ?? 5} min={0.1} max={600} step={0.5} onChange={(v) => set((x) => void (x.fade = v))} /></Field>
          </div>
        </>
      )}
      {a.kind === 'emitter' && (
        <>
          <div class="grid2">
            <Field label="A second"><Num value={a.rate ?? 10} min={0} max={500} step={0.5} onChange={(v) => set((x) => void (x.rate = v))} /></Field>
            <Field label="Speed (m/s)"><Num value={a.speed ?? 1} min={0} max={100} step={0.1} onChange={(v) => set((x) => void (x.speed = v))} /></Field>
            <Field label="At most"><Num value={a.max ?? 0} min={0} max={5000} onChange={(v) => set((x) => void (x.max = v || undefined))} /></Field>
            <Field label="Removed after (s)"><Num value={a.life ?? 0} min={0} max={3600} onChange={(v) => set((x) => void (x.life = v || undefined))} /></Field>
          </div>
          <p class="small">Drops: <b>{a.template ? a.template.name || a.template.kind : 'water'}</b></p>
          <div class="row" style={{ gap: '6px' }}>
            <button class="small" onClick={() => set((x) => void (x.template = undefined))}>Water</button>
            <button class="small" disabled={!sel || sel.kind === 'water' || sel.kind === 'plane'} onClick={() => sel && set((x) => void (x.template = { ...JSON.parse(JSON.stringify(sel)), vx: 0, vy: 0, spin: 0 }))}>The selected thing</button>
          </div>
        </>
      )}
      {a.kind === 'peg' && <Field label="Catches round things within (m)"><Num value={a.snap ?? 0.35} min={0.05} max={5} step={0.05} onChange={(v) => set((x) => void (x.snap = v))} /></Field>}
      <button class="danger" onClick={deleteSelection}>Delete</button>
    </div>
  );
}

/** The selection's panel, or the scene's. */
export function SidePanel() {
  void simTick.value;
  const s = current();
  if (!s) return null;
  if (selJoint.value) {
    const j = (designing() ? s.joints : [...(sim.current?.joints.values() ?? [])].map((x) => x.def)).find((x) => x.id === selJoint.value);
    if (j) return <JointPanel j={j} />;
  }
  if (selAtt.value) {
    const a = (designing() ? s.attachments : [...(sim.current?.atts.values() ?? [])]).find((x) => x.id === selAtt.value);
    if (a) return <AttachmentPanel a={a} />;
  }
  const o = selectedObject();
  if (o) return <ObjectPanels key={o.id} o={o} />;
  if (selection.value.length > 1) return <div class="sb-panel"><p>{selection.value.length} things selected.</p><button class="danger" onClick={deleteSelection}>Delete them</button></div>;
  return <ScenePanels />;
}
