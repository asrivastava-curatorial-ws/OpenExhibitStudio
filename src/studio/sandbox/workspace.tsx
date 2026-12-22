// Sandbox workspace: 2D physics scenes for hands-on exhibits. Draw with the sketch tool (loops become circles,
// boxes and shapes; a small circle on things an axle; a zig-zag a spring; a scribble rubs out; a line a track) or
// the shape tools; join things with axles (and motors), glue, springs, chains and belts; add thrusters, fans,
// laser pens, tracers, water and emitters; press play. While it runs, drag things about; stop to go back to the
// start, or keep the run's state as the start. Visitors get the tools, on-screen controls, parts tray and lesson
// set under Visitors (preview them with “Visitors”); “Add to scene” puts the sandbox in an exhibit scene.

import '../../styles/sandbox.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SbObject } from '../../shared/model';
import { makeLayer } from '../../shared/defs';
import { errorToast, promptBox, confirmBox, toast } from '../../ui/kit';
import { doc, scene, update } from '../state';
import { SandboxSim, MATERIALS } from '../../engine/sandbox/sim';
import { SandboxTools, TOOLS, sbId as newSbId, type ToolId } from '../../engine/sandbox/tools';
import { drawSandbox, toScreen, toWorldPt, type View } from '../../engine/sandbox/draw';
import { KioskUi, type KioskState } from '../../engine/sandbox/kiosk';
import { sandboxView } from '../../engine/sandbox/layer';
import { SANDBOX_EXAMPLES } from '../../engine/sandbox/examples';
import type { P } from '../../engine/sandbox/geom';
import {
  changeSandbox, commit, current, deleteSelection, designing, newSandbox, newStyle, output, sandboxes, sbId, selAtt, selJoint, selection, showVelocities, signature, sim, simTick, tool,
  visitorPreview,
} from './state';
import { SidePanel } from './panels';

export function SandboxWorkspace() {
  const s = current();
  if (!s) return <NoSandbox />;
  return <Editor key={s.id} />;
}

function NoSandbox() {
  return (
    <div class="empty" style={{ maxWidth: '980px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Physics sandbox</h2>
      <p>Hands-on physics for kiosks and touch tables: visitors draw shapes, add axles, springs, motors, fans and water, and watch them move. Start empty or from one of these:</p>
      <div class="sb-cards">
        <button class="card" onClick={() => newSandbox()}>
          <b>Empty sandbox</b>
          <span class="small muted">Ground, sky and gravity.</span>
        </button>
        {SANDBOX_EXAMPLES.map((e) => (
          <button key={e.id} class="card" onClick={() => newSandbox(e.id)}>
            <b>{e.title}</b>
            <span class="small muted">{e.summary}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const RUN_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function Editor() {
  const s = current()!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [running, setRunning] = useState(false);
  const [time, setTime] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [examples, setExamples] = useState(false);
  const view = useRef<{ x: number; y: number; zoom: number }>({ ...s.view });
  const lastSig = useRef('');
  const toolsRef = useRef<SandboxTools | null>(null);
  const ui = useRef(new KioskUi());
  const kiosk = useRef<KioskState | null>(null);
  const held = useRef(new Map<number, string>());
  const slider = useRef<{ c: NonNullable<NonNullable<typeof s.kiosk>['controls']>[number]; x: number; w: number } | null>(null);

  // The simulation follows the design (undo, panels) while designing.
  const mine = useRef<SandboxSim | null>(null);
  if (!sim.current || sim.current.def.id !== s.id || (mine.current && sim.current !== mine.current)) {
    sim.current = new SandboxSim(s, { log: (t, k) => {
      output.value = [...output.value.slice(-50), t];
      if (k === 'error') toast(t, 'warn');
    } });
    mine.current = sim.current;
    lastSig.current = signature(s);
  }
  if (!mine.current) mine.current = sim.current;
  const sig = signature(s);
  if (sig !== lastSig.current) {
    lastSig.current = sig;
    if (designing()) sim.current.load(s);
  }

  // For tests: the running simulation and the stage's view.
  (window as any).__sbTest = { sim: () => sim.current, view: () => cssView(), canvas: () => canvas.current };

  const cssView = (): View => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return { x: view.current.x, y: view.current.y, zoom: view.current.zoom * (r.height / 1080), w: r.width, h: r.height };
  };

  useEffect(() => {
    const tools = new SandboxTools({
      sim: sim.current!,
      view: cssView,
      style: () => newStyle.value,
      changed: () => {
        commit();
        lastSig.current = signature(current());
        simTick.value++;
      },
      selection: () => selection.value,
      select: (ids) => {
        selection.value = ids;
        selJoint.value = selAtt.value = '';
      },
    });
    toolsRef.current = tools;
    kiosk.current = { sim: sim.current!, tools, step: 0, done: new Set(), held: new Set() };
    let raf = 0;
    let last = performance.now();
    let n = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const c = canvas.current;
      const sm = sim.current;
      if (!c || !sm) return;
      const now = performance.now();
      sm.advance((now - last) / 1000);
      last = now;
      tools.tool = tool.value;
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const v = cssView();
      drawSandbox(g, sm, v, { selection: new Set(selection.value), velocities: showVelocities.value });
      drawVisitorFrame(g, v);
      tools.overlay(g, v);
      highlightPick(g, sm, v);
      if (visitorPreview.value && kiosk.current) ui.current.draw(g, r.width, r.height, kiosk.current);
      drawGraphs(g, sm, r.width, r.height);
      if (++n % 6 === 0) {
        setTime(sm.time);
        setRunning(sm.running);
        if (sm.running && n % 12 === 0) simTick.value++;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Only this editor's own simulation goes (a newer editor may already have made its own).
  useEffect(() => () => {
    if (sim.current === mine.current) sim.current = null;
  }, []);

  /** The frame visitors see (16:9 at the saved view). */
  const drawVisitorFrame = (g: CanvasRenderingContext2D, v: View) => {
    const cur = current();
    if (!cur) return;
    const hw = (1920 / 2) / cur.view.zoom, hh = (1080 / 2) / cur.view.zoom;
    const a = toScreen(v, [cur.view.x - hw, cur.view.y + hh]), b = toScreen(v, [cur.view.x + hw, cur.view.y - hh]);
    g.save();
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.setLineDash([8, 6]);
    g.lineWidth = 1;
    g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    g.restore();
  };

  /** Selected joint or attachment. */
  const highlightPick = (g: CanvasRenderingContext2D, sm: SandboxSim, v: View) => {
    let at: P | null = null;
    if (selJoint.value) at = sm.jointEnds(selJoint.value)?.[0] ?? null;
    if (selAtt.value) {
      const a = sm.atts.get(selAtt.value);
      at = a ? sm.attachmentPose(a)?.at ?? null : null;
    }
    if (!at) return;
    const p = toScreen(v, at);
    g.save();
    g.strokeStyle = '#58a6ff';
    g.lineWidth = 2;
    g.beginPath();
    g.arc(p[0], p[1], 12, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  };

  const play = () => {
    const sm = sim.current!;
    if (sm.running) sm.stop();
    else sm.start();
    setRunning(sm.running);
    simTick.value++;
  };
  const stop = () => {
    const sm = sim.current!;
    sm.stop();
    sm.load(current()!);
    sm.time = 0;
    lastSig.current = signature(current());
    if (kiosk.current) {
      kiosk.current.step = 0;
      kiosk.current.done.clear();
    }
    setRunning(false);
    setTime(0);
    simTick.value++;
  };
  const keep = () => {
    const sm = sim.current!;
    const sc = sm.scene();
    changeSandbox((x) => {
      x.objects = sc.objects;
      x.joints = sc.joints;
      x.attachments = sc.attachments;
    });
    sm.stop();
    sm.load(current()!);
    lastSig.current = signature(current());
    setRunning(false);
    toast('This moment is now the start');
  };

  // Keys: tools, play, delete, copy and paste; arrows and letters reach the simulation while it runs.
  useEffect(() => {
    let clip: SbObject[] = [];
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input,textarea,select,[contenteditable]') || document.querySelector('.modal-back')) return;
      const sm = sim.current;
      if (!sm) return;
      if (sm.running && (RUN_KEYS.has(e.key) || /^[a-z0-9]$/i.test(e.key)) && !e.ctrlKey && !e.metaKey) {
        const used = [...sm.joints.values()].some((j) => Object.values(j.def.keys ?? {}).includes(e.key)) || [...sm.atts.values()].some((a) => a.keys?.split(/\s+/).includes(e.key));
        if (used || RUN_KEYS.has(e.key)) {
          if (!e.repeat) sm.key(e.key, true);
          e.preventDefault();
          return;
        }
      }
      if (toolsRef.current?.key(e.key)) {
        e.preventDefault();
        return;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === ' ' && !ctrl) {
        e.preventDefault();
        play();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !ctrl) {
        e.preventDefault();
        deleteSelection();
      } else if (ctrl && e.key.toLowerCase() === 'c') {
        clip = sm.objects().filter((o) => selection.value.includes(o.id));
      } else if (ctrl && e.key.toLowerCase() === 'v' && clip.length) {
        e.preventDefault();
        const ids: string[] = [];
        for (const o of clip) {
          const c: SbObject = JSON.parse(JSON.stringify(o));
          c.id = newSbId('O');
          c.x += 0.5;
          c.y -= 0.5;
          if (c.points && c.kind === 'chain') c.points = c.points.map((p) => [p[0] + 0.5, p[1] - 0.5]);
          sm.add(c);
          ids.push(c.id);
        }
        selection.value = ids;
        commit();
      } else if (ctrl && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const ids: string[] = [];
        for (const o of sm.objects().filter((x) => selection.value.includes(x.id))) {
          const c: SbObject = { ...JSON.parse(JSON.stringify(o)), id: newSbId('O'), x: o.x + 0.5, y: o.y + 0.5 };
          sm.add(c);
          ids.push(c.id);
        }
        selection.value = ids;
        commit();
      } else if (!ctrl && !e.altKey && e.key.length === 1) {
        const t2 = TOOLS.find((x) => x.key === e.key.toLowerCase());
        if (t2) tool.value = t2.id;
        else if (e.key === '+' || e.key === '=') zoomBy(1.25);
        else if (e.key === '-') zoomBy(0.8);
      } else if (e.key === 'Home') {
        view.current = { ...current()!.view };
      } else if (e.key === 'Escape') {
        toolsRef.current?.cancel();
        selection.value = [];
        selJoint.value = selAtt.value = '';
      }
    };
    const off = (e: KeyboardEvent) => sim.current?.key(e.key, false);
    window.addEventListener('keydown', on);
    window.addEventListener('keyup', off);
    return () => {
      window.removeEventListener('keydown', on);
      window.removeEventListener('keyup', off);
    };
  }, []);

  const zoomBy = (k: number, at?: P) => {
    const v = view.current;
    const before = at ? toWorldPt(cssView(), at) : null;
    v.zoom = Math.max(4, Math.min(2000, v.zoom * k));
    if (before && at) {
      const after = toWorldPt(cssView(), at);
      v.x += before[0] - after[0];
      v.y += before[1] - after[1];
    }
  };

  const local = (e: PointerEvent | MouseEvent): P => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const pan = useRef<{ from: P; v: { x: number; y: number }; moved: boolean } | null>(null);

  /** Joint or attachment markers under a point (screen). */
  const pickMarker = (p: P): { joint?: string; att?: string } | null => {
    const sm = sim.current!;
    const v = cssView();
    for (const [id] of sm.joints) {
      const e = sm.jointEnds(id);
      if (!e) continue;
      for (const end of e) {
        const q = toScreen(v, end);
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 9) return { joint: id };
      }
    }
    for (const a of sm.atts.values()) {
      const pose = sm.attachmentPose(a);
      if (!pose) continue;
      const q = toScreen(v, pose.at);
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 11) return { att: a.id };
    }
    return null;
  };

  const onDown = (e: PointerEvent) => {
    const c = canvas.current!;
    c.setPointerCapture(e.pointerId);
    setMenu(null);
    const p = local(e);
    if (e.button === 1 || e.button === 2) {
      pan.current = { from: p, v: { x: view.current.x, y: view.current.y }, moved: false };
      return;
    }
    // The visitors' controls (preview).
    if (visitorPreview.value && kiosk.current) {
      const hit = ui.current.hit(p[0], p[1]);
      if (hit) {
        const sm = sim.current!;
        if (hit.kind === 'tool') tool.value = hit.tool;
        else if (hit.kind === 'play') play();
        else if (hit.kind === 'reset') stop();
        else if (hit.kind === 'lesson') kiosk.current.step = hit.step;
        else if (hit.kind === 'part') toolsRef.current?.grabPart(hit.part, toWorldPt(cssView(), p));
        else if (hit.kind === 'control') {
          const ct = hit.control;
          if (ct.kind === 'slider') {
            slider.current = { c: ct, x: hit.x, w: hit.w };
            setSlider(p[0]);
          } else if (ct.kind === 'switch') sm.control(ct, !sm.controlValue(ct));
          else {
            held.current.set(e.pointerId, ct.id);
            kiosk.current.held.add(ct.id);
            sm.control(ct, true);
          }
        }
        return;
      }
    }
    if (['move', 'sketch', 'drag', 'rotate'].includes(tool.value) && !e.shiftKey) {
      const m = pickMarker(p);
      if (m) {
        selection.value = [];
        selJoint.value = m.joint ?? '';
        selAtt.value = m.att ?? '';
        return;
      }
    }
    if (selJoint.value || selAtt.value) {
      selJoint.value = '';
      selAtt.value = '';
    }
    toolsRef.current?.down(toWorldPt(cssView(), p), { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, clicks: e.detail });
  };
  const setSlider = (x: number) => {
    const sl = slider.current;
    if (!sl) return;
    const f = Math.max(0, Math.min(1, (x - sl.x) / (sl.w || 1)));
    sim.current?.control(sl.c, (sl.c.min ?? 0) + ((sl.c.max ?? 1) - (sl.c.min ?? 0)) * f);
  };
  const onMove = (e: PointerEvent) => {
    const p = local(e);
    if (pan.current) {
      const v = cssView();
      const dx = (p[0] - pan.current.from[0]) / v.zoom, dy = (p[1] - pan.current.from[1]) / v.zoom;
      if (Math.abs(dx) + Math.abs(dy) > 2 / v.zoom) pan.current.moved = true;
      view.current.x = pan.current.v.x - dx;
      view.current.y = pan.current.v.y + dy;
      return;
    }
    if (slider.current) {
      setSlider(p[0]);
      return;
    }
    toolsRef.current?.move(toWorldPt(cssView(), p));
  };
  const onUp = (e: PointerEvent) => {
    const p = local(e);
    if (pan.current) {
      const moved = pan.current.moved;
      pan.current = null;
      if (!moved && e.button === 2) {
        const id = sim.current!.objectAt(toWorldPt(cssView(), p));
        if (id) {
          if (!selection.value.includes(id)) selection.value = [id];
          setMenu({ x: e.clientX, y: e.clientY, id });
        }
      }
      return;
    }
    if (slider.current) {
      slider.current = null;
      return;
    }
    const h = held.current.get(e.pointerId);
    if (h) {
      held.current.delete(e.pointerId);
      kiosk.current?.held.delete(h);
      const c = current()?.kiosk?.controls?.find((x) => x.id === h);
      if (c) sim.current?.control(c, false);
      return;
    }
    toolsRef.current?.up(toWorldPt(cssView(), p));
  };

  const addToScene = () => {
    const sc = scene.value;
    if (!sc) {
      toast('Open a scene in Screens first', 'warn');
      return;
    }
    const l = makeLayer('sandbox', sc.width / 2, sc.height / 2);
    l.props.sandbox = s.id;
    l.x = 0;
    l.y = 0;
    l.w = sc.width;
    l.h = sc.height;
    l.name = s.name;
    update((d) => void d.scenes.find((x) => x.id === sc.id)?.layers.push(l));
    toast(`Added to the scene “${sc.name}”`);
  };

  const st = newStyle.value;
  return (
    <div class="sb-ws">
      <div class="sb-top">
        <select value={s.id} onChange={(e) => {
          sim.current = null;
          sbId.value = e.currentTarget.value;
          selection.value = [];
        }}>
          {sandboxes().map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <button onClick={() => {
          sim.current = null;
          newSandbox();
        }}>+ New</button>
        <div class="sb-menuwrap">
          <button onClick={() => setExamples(!examples)}>Examples ▾</button>
          {examples && (
            <div class="sb-menu" onMouseLeave={() => setExamples(false)}>
              {SANDBOX_EXAMPLES.map((x) => (
                <button key={x.id} class="sb-menu-item" title={x.summary} onClick={() => {
                  setExamples(false);
                  sim.current = null;
                  newSandbox(x.id);
                }}>{x.title}</button>
              ))}
            </div>
          )}
        </div>
        <button onClick={async () => {
          const n = await promptBox('Rename sandbox', s.name);
          if (n?.trim()) changeSandbox((x) => void (x.name = n.trim()));
        }}>Rename</button>
        <button class="danger" onClick={async () => {
          if (!(await confirmBox('Delete sandbox', `Delete “${s.name}”?`, 'Delete', true))) return;
          sim.current = null;
          update((d) => void (d.sandboxes = d.sandboxes?.filter((x) => x.id !== s.id)));
          sbId.value = '';
        }}>Delete</button>
        <span class="grow" />
        <button title="Visitors see this part of the scene (the dashed frame)" onClick={() => changeSandbox((x) => void (x.view = { ...view.current }))}>Use this view for visitors</button>
        <button class={visitorPreview.value ? 'blue' : ''} title="See and try what visitors get" onClick={() => {
          visitorPreview.value = !visitorPreview.value;
          // Visitors start with their first tool.
          const kt = current()?.kiosk?.tools ?? [];
          if (visitorPreview.value && kt.length && !kt.includes(tool.value)) tool.value = kt[0] as ToolId;
        }}>Visitors</button>
        <button class="primary" onClick={addToScene}>Add to scene</button>
      </div>
      <div class="sb-main">
        <div class="sb-stage">
          <canvas ref={canvas} class={`sb-canvas tool-${tool.value}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => toolsRef.current?.cancel()}
            onWheel={(e) => {
              e.preventDefault();
              zoomBy(Math.pow(1.0015, -e.deltaY), local(e));
            }}
            onContextMenu={(e) => e.preventDefault()} onDblClick={(e) => e.preventDefault()} />
          {!designing() && <div class="sb-banner">{running ? 'Running' : 'Paused'} · {time.toFixed(1)} s — ■ goes back to the start; 📌 keeps this moment as the start</div>}
          {menu && <ObjectMenu x={menu.x} y={menu.y} id={menu.id} onClose={() => setMenu(null)} />}
        </div>
        <div class="sb-side"><SidePanel /></div>
      </div>
      <div class="sb-bottom">
        <div class="sb-tools">
          {TOOLS.map((t) => (
            <button key={t.id} class={`sb-tool${tool.value === t.id ? ' on' : ''}`} title={`${t.label} (${t.key.toUpperCase()}): ${t.help}`} onClick={() => (tool.value = t.id as ToolId)}>
              <span class="sb-tool-icon">{t.icon}</span>
              <span class="sb-tool-label">{t.label}</span>
            </button>
          ))}
        </div>
        <div class="sb-play">
          <button class={`sb-playbtn${running ? ' on' : ''}`} title="Play / pause (Space)" onClick={play}>{running ? '❚❚' : '▶'}</button>
          <button title="Back to the start" disabled={designing()} onClick={stop}>■</button>
          <button title="Keep this moment as the start" disabled={designing()} onClick={keep}>📌</button>
          <select title="Time speed" value={String(s.world.timeScale ?? 1)} onChange={(e) => {
            const v = Number(e.currentTarget.value);
            sim.current?.setWorld((w) => void (w.timeScale = v));
            changeSandbox((x) => void (x.world.timeScale = v));
          }}>
            {['0.1', '0.25', '0.5', '1', '2', '4'].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </div>
        <div class="sb-style">
          <label title="Colour of new things (empty: a different one each time)">
            <input type="color" value={st.color || '#58a6ff'} onInput={(e) => (newStyle.value = { ...st, color: e.currentTarget.value })} />
          </label>
          <button class={`small${st.color ? '' : ' blue'}`} title="A different colour each time" onClick={() => (newStyle.value = { ...st, color: '' })}>🎨</button>
          <select title="Material of new things" value={st.material} onChange={(e) => (newStyle.value = { ...st, material: e.currentTarget.value })}>
            {Object.keys(MATERIALS).map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <label class="small" title="Speed arrows"><input type="checkbox" checked={showVelocities.value} onChange={(e) => (showVelocities.value = e.currentTarget.checked)} /> Speeds</label>
          <button class="small" title="Zoom out (−)" onClick={() => zoomBy(0.8)}>−</button>
          <button class="small" title="Zoom in (+)" onClick={() => zoomBy(1.25)}>+</button>
          <button class="small" title="The visitors' view (Home)" onClick={() => (view.current = { ...current()!.view })}>⌂</button>
        </div>
      </div>
    </div>
  );
}

function ObjectMenu(p: { x: number; y: number; id: string; onClose: () => void }) {
  const sm = sim.current;
  useEffect(() => {
    const close = () => p.onClose();
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  if (!sm) return null;
  const o = sm.objects().find((x) => x.id === p.id);
  if (!o) return null;
  const item = (label: string, run: () => void, disabled = false) => (
    <button class="sb-menu-item" disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={() => {
      p.onClose();
      try {
        run();
      } catch (e) {
        errorToast(e);
      }
      simTick.value++;
    }}>{label}</button>
  );
  return (
    <div class="sb-menu sb-ctx" style={{ left: `${p.x}px`, top: `${p.y}px` }} onPointerDown={(e) => e.stopPropagation()}>
      {item(o.fixed ? 'Unglue from the background' : 'Glue to the background', () => {
        sm.change(o.id, (x) => void (x.fixed = !x.fixed));
        commit();
      })}
      {item('Turn into water', () => {
        sm.liquify(o.id);
        commit();
      }, !['circle', 'box', 'polygon', 'gear'].includes(o.kind))}
      {item('Duplicate', () => {
        const c: SbObject = { ...JSON.parse(JSON.stringify(o)), id: newSbId('O'), x: o.x + 0.5, y: o.y + 0.5 };
        sm.add(c);
        selection.value = [c.id];
        commit();
      })}
      {item('Add a tracer', () => {
        sm.addAttachment({ id: newSbId('R'), kind: 'tracer', on: o.id, at: [0, 0], angle: 0, color: '#ffd33d', size: 3, fade: 5 });
        commit();
      }, ['water', 'plane'].includes(o.kind))}
      {item('Graph its speed', () => changeSandbox((x) => void (x.plots ??= []).push({ id: newSbId('G'), obj: o.id, what: 'speed', color: '#58a6ff' })), ['water', 'plane', 'chain'].includes(o.kind))}
      {item('Delete', () => {
        selection.value = [o.id];
        deleteSelection();
      })}
    </div>
  );
}

/** Graphs of the scene's plots, bottom left over the stage. */
function drawGraphs(g: CanvasRenderingContext2D, sm: SandboxSim, w: number, h: number) {
  const plots = sm.def.plots ?? [];
  if (!plots.length) return;
  const gw = 260, gh = 110, pad = 10;
  plots.slice(0, 4).forEach((p, i) => {
    const x0 = pad + i * (gw + pad), y0 = h - gh - pad;
    if (x0 + gw > w) return;
    g.save();
    g.fillStyle = 'rgba(13,17,23,0.85)';
    g.fillRect(x0, y0, gw, gh);
    g.strokeStyle = '#30363d';
    g.strokeRect(x0 + 0.5, y0 + 0.5, gw - 1, gh - 1);
    const data = sm.plots.get(p.id) ?? [];
    const name = sm.objs.get(p.obj)?.def.name || 'thing';
    g.fillStyle = '#c9d1d9';
    g.font = "11px 'JetBrains Mono', monospace";
    const last = data.length ? data[data.length - 1] : NaN;
    g.fillText(`${name} · ${p.what} ${Number.isFinite(last) ? last.toFixed(2) : ''}`, x0 + 8, y0 + 14);
    if (data.length >= 4) {
      const t1 = data[data.length - 2], t0 = Math.max(data[0], t1 - 10);
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < data.length; k += 2) if (data[k] >= t0) {
        lo = Math.min(lo, data[k + 1]);
        hi = Math.max(hi, data[k + 1]);
      }
      if (hi - lo < 1e-6) {
        hi += 0.5;
        lo -= 0.5;
      }
      g.strokeStyle = p.color;
      g.lineWidth = 1.5;
      g.beginPath();
      let first = true;
      for (let k = 0; k < data.length; k += 2) {
        if (data[k] < t0) continue;
        const x = x0 + 8 + ((data[k] - t0) / Math.max(1e-6, t1 - t0)) * (gw - 16);
        const y = y0 + gh - 10 - ((data[k + 1] - lo) / (hi - lo)) * (gh - 30);
        if (first) g.moveTo(x, y);
        else g.lineTo(x, y);
        first = false;
      }
      g.stroke();
      g.fillStyle = '#8b949e';
      g.fillText(hi.toFixed(1), x0 + gw - 44, y0 + 28);
      g.fillText(lo.toFixed(1), x0 + gw - 44, y0 + gh - 6);
    }
    g.restore();
  });
}
