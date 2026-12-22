// Circuits: electronics-only exhibits. Design the circuit on a breadboard, program it with
// blocks, a node flow, a light/motion sequence or code, simulate it, test it on the real board
// over USB, then upload it (or let a Runner drive it). Checks, a parts list and a wiring guide
// help people build it.
import '../../styles/circuits.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardId, Circuit, CircuitPart } from '../../shared/model';
import { api } from '../../shared/api';
import { BOARDS, BOARD_LIST, boardPin } from '../../circuits/boards';
import { WIRE_PALETTE, colorName } from '../../circuits/checks';
import { boardLed, partViews, solve } from '../../circuits/netlist';
import { PARTS, PART_CATEGORIES, PART_LIST } from '../../circuits/parts';
import { Field, Modal, Select, confirmBox, promptBox, toast, errorToast } from '../../ui/kit';
import { doc, update } from '../state';
import { BlocksEditor } from './blocks';
import { Designer, PartThumb, removeSelected, wireColor } from './designer';
import { BomDialog, CodePane, ExhibitDialog, GuideDialog, LiveDialog, UploadDialog } from './dialogs';
import { FlowEditor } from './flow';
import { addPart, circId, compiled, consoleTab, currentCircuit, inputFor, makeCircuit, run, sel, sendMessage, setInput, simInputs, simTick, startRun, stopRun, syncAudio, updateCircuit } from './model';
import { Scope } from './scope';
import { SequenceEditor } from './sequence';
import { STARTERS } from './starters';

export function CircuitsWorkspace() {
  const c = currentCircuit();
  if (!c) return <NoCircuit />;
  return <Circuits key={c.id} c={c} />;
}

function NoCircuit() {
  const [open, setOpen] = useState(false);
  return (
    <div class="empty" style={{ maxWidth: '760px', margin: '40px auto', textAlign: 'left' }}>
      <h2>Electronics-only exhibits</h2>
      <p>Build exhibits from LEDs, buttons, dials, sensors, servos, buzzers, displays and NeoPixels. Design the circuit on a breadboard, program it with blocks (or a node flow, a light sequence, or code), try it in the simulator, test it on the real board, then upload it.</p>
      <p class="muted">Boards: Arduino Uno, Nano and Mega, ESP32, ESP8266, Raspberry Pi Pico, the Raspberry Pi’s GPIO pins and the ExpEYES-17 science lab.</p>
      <button class="primary" onClick={() => setOpen(true)}>New circuit…</button>
      {open && <NewCircuit onClose={() => setOpen(false)} />}
    </div>
  );
}

function NewCircuit(p: { onClose: () => void }) {
  const [board, setBoard] = useState<BoardId>('uno');
  const make = (starter?: (typeof STARTERS)[number]) => {
    const n = (doc.value?.circuits?.length ?? 0) + 1;
    const c = starter ? starter.make(board) : makeCircuit(`Circuit ${n}`, board);
    update((d) => void (d.circuits ??= []).push(c));
    circId.value = c.id;
    sel.value = null;
    p.onClose();
  };
  return (
    <Modal title="New circuit" onClose={p.onClose} wide>
      <Field label="Board">
        <Select value={board} onChange={setBoard} options={BOARD_LIST.map((b) => [b, BOARDS[b].name] as [BoardId, string])} />
      </Field>
      <div class="grid3">
        <button class="card" style={{ textAlign: 'left' }} onClick={() => make()}>
          <b>Empty</b>
          <div class="small muted">The board and a breadboard.</div>
        </button>
        {STARTERS.filter((s) => !s.boards || s.boards.includes(board)).map((s) => (
          <button key={s.id} class="card" style={{ textAlign: 'left' }} onClick={() => make(s)}>
            <b>{s.name}</b>
            <div class="small muted">{s.help}</div>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function Circuits(p: { c: Circuit }) {
  const c = p.c;
  const comp = compiled.value;
  const r = run.value;
  const running = !!r.kind && r.circuit === c.id;
  const [dialog, setDialog] = useState<'' | 'new' | 'upload' | 'live' | 'exhibit' | 'bom' | 'guide'>('');
  const [showCode, setShowCode] = useState(false);
  const [paneW, setPaneW] = useState(() => Number(localStorage.getItem('oex-circ-pane')) || 520);
  const [gpio, setGpio] = useState(false);
  useEffect(() => void api('/api/circuits').then((s) => setGpio(!!s.gpio)).catch(() => {}), []);
  useEffect(() => () => void stopRun(), []);

  const tick = simTick.value;
  const sim = useMemo(() => {
    if (!running || !comp) return null;
    const st = { ...r.state, inputs: simInputs.value };
    const volts = solve(comp.netlist, st);
    return { views: partViews(comp.netlist, st, volts), led: boardLed(comp.netlist, st), volts };
  }, [running, r.state, simInputs.value, comp, tick]);

  useEffect(() => {
    if (!sim) return syncAudio(new Map());
    const tones = new Map<string, number>();
    for (const [id, v] of sim.views) if (v.tone) tones.set(id, v.tone);
    syncAudio(tones);
  }, [sim]);

  const errors = comp?.issues.filter((i) => i.level === 'error').length ?? 0;
  const warns = (comp?.issues.filter((i) => i.level === 'warn').length ?? 0) + (comp?.notes.filter((n) => n.level === 'warn').length ?? 0);

  const simulate = async () => {
    if (running) return stopRun();
    if (c.program.mode === 'code' && (c.board === 'rpi' || c.board === 'expeyes')) {
      toast(`Code for ${BOARDS[c.board].name} runs on it: the simulator runs Arduino sketches and MicroPython, and blocks, flows and sequences for every board.`, 'warn', 6000);
      return;
    }
    if (errors) {
      consoleTab.value = 'checks';
      toast(`${errors} problem${errors > 1 ? 's' : ''} in the circuit: the parts concerned will not react`, 'warn');
    }
    consoleTab.value = errors ? 'checks' : c.parts.some((q) => PARTS[q.type]?.sim?.length || PARTS[q.type]?.press || PARTS[q.type]?.toggle) ? 'inputs' : 'serial';
    await startRun('sim').catch(errorToast);
  };

  const changeBoard = async (b: BoardId) => {
    const lost = c.wires.filter((w) => [w.a, w.b].some(([part, pin]) => part === 'board' && !boardPin(BOARDS[b], pin)));
    if (lost.length && !(await confirmBox(`Switch to ${BOARDS[b].name}?`, `${lost.length} wire${lost.length > 1 ? 's go' : ' goes'} to pins this board does not have and will be removed.`, 'Switch'))) return;
    await stopRun();
    updateCircuit((cc) => {
      cc.board = b;
      cc.wires = cc.wires.filter((w) => !lost.includes(w));
      if (b === 'rpi') cc.run = 'runner';
    });
  };

  const startDrag = (e: PointerEvent) => {
    const x0 = e.clientX;
    const w0 = paneW;
    const move = (ev: PointerEvent) => setPaneW(Math.max(320, Math.min(window.innerWidth - 480, w0 - (ev.clientX - x0))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      localStorage.setItem('oex-circ-pane', String(paneW));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const list = doc.value?.circuits ?? [];
  return (
    <div class="circ-ws">
      <div class="circ-toolbar">
        <Select value={c.id} onChange={(id) => { void stopRun(); circId.value = id; sel.value = null; }} options={list.map((x) => [x.id, x.name] as [string, string])} />
        <button class="icon" title="New circuit" onClick={() => setDialog('new')}>＋</button>
        <button class="icon" title="Rename" onClick={async () => { const n = await promptBox('Circuit name', c.name); if (n) updateCircuit((cc) => void (cc.name = n)); }}>✎</button>
        <button class="icon" title="Delete this circuit" onClick={async () => { if (await confirmBox(`Delete ${c.name}?`, 'Its parts, wiring and program go too.', 'Delete', true)) { void stopRun(); update((d) => void (d.circuits = (d.circuits ?? []).filter((x) => x.id !== c.id))); circId.value = ''; } }}>🗑</button>
        <span class="sep" />
        <Select value={c.board} onChange={changeBoard} options={BOARD_LIST.map((b) => [b, BOARDS[b].name] as [BoardId, string])} />
        <Select value={c.breadboard} onChange={(bb) => updateCircuit((cc) => { cc.breadboard = bb; if (bb === 'none') cc.wires = cc.wires.filter((w) => w.a[0] !== 'bb' && w.b[0] !== 'bb'); })} options={[['none', 'no breadboard'], ['half', 'half breadboard'], ['full', 'full breadboard']]} />
        <span class="sep" />
        <button class={running && r.kind === 'sim' ? 'danger' : 'primary'} onClick={simulate} disabled={running && r.kind !== 'sim'}>{running && r.kind === 'sim' ? '■ Stop' : '▶ Simulate'}</button>
        <button class={running && r.kind !== 'sim' ? 'danger' : ''} onClick={() => (running && r.kind !== 'sim' ? stopRun() : setDialog('live'))} disabled={running && r.kind === 'sim'} title="Run the program here and drive the real board over USB">{running && r.kind !== 'sim' ? '■ Stop test' : c.board === 'expeyes' ? 'Run on ExpEYES…' : 'Test on board…'}</button>
        <button onClick={() => setDialog('upload')}>{c.board === 'rpi' ? 'Run on the Pi…' : c.board === 'expeyes' ? 'Run…' : 'Upload…'}</button>
        <button onClick={() => setDialog('exhibit')} title="How this circuit runs in the exhibit, and its events">In the exhibit…</button>
        <span class="grow" />
        <button class={`pill-btn${errors ? ' red' : warns ? ' amber' : ''}`} onClick={() => (consoleTab.value = 'checks')}>{errors ? `${errors} problem${errors > 1 ? 's' : ''}` : warns ? `${warns} warning${warns > 1 ? 's' : ''}` : 'Checks ✓'}</button>
        <button onClick={() => setDialog('bom')}>Parts list</button>
        <button onClick={() => setDialog('guide')}>Wiring guide</button>
      </div>
      <div class="circ-body">
        <PartsBin disabled={running} />
        <div class="circ-center">
          <Inspector c={c} running={running} />
          <Designer c={c} running={running} views={sim?.views ?? null} boardLed={sim?.led ?? 0} volts={sim?.volts ?? null} />
          <Console c={c} running={running} />
        </div>
        <div class="circ-split" onPointerDown={startDrag} />
        <div class="circ-pane" style={{ width: `${paneW}px` }}>
          <div class="pane-head row">
            <span class="muted small">Program</span>
            <Select value={c.program.mode} onChange={(mode) => { void stopRun(); updateCircuit((cc) => void (cc.program.mode = mode)); setShowCode(false); }} options={[['blocks', 'Blocks'], ['flow', 'Node flow'], ['sequence', 'Light & motion sequence'], ['code', BOARDS[c.board].fqbn || BOARDS[c.board].micropython ? 'Code (C++ / MicroPython)' : 'Code']]} />
            <span class="grow" />
            {c.program.mode !== 'code' && (BOARDS[c.board].fqbn || BOARDS[c.board].micropython) && (
              <button class={showCode ? 'blue' : ''} onClick={() => setShowCode(!showCode)} title="See the code made from your program">{'</> Code'}</button>
            )}
          </div>
          <div class="pane-body">
            {showCode && c.program.mode !== 'code' ? (
              <CodePane c={c} />
            ) : c.program.mode === 'blocks' ? (
              <BlocksEditor c={c} />
            ) : c.program.mode === 'flow' ? (
              <FlowEditor c={c} />
            ) : c.program.mode === 'sequence' ? (
              <SequenceEditor c={c} />
            ) : (
              <CodePane c={c} />
            )}
          </div>
        </div>
      </div>
      {dialog === 'new' && <NewCircuit onClose={() => setDialog('')} />}
      {dialog === 'upload' && <UploadDialog c={c} onClose={() => setDialog('')} />}
      {dialog === 'live' && <LiveDialog c={c} gpio={gpio} onClose={() => setDialog('')} />}
      {dialog === 'exhibit' && <ExhibitDialog c={c} onClose={() => setDialog('')} />}
      {dialog === 'bom' && <BomDialog c={c} onClose={() => setDialog('')} />}
      {dialog === 'guide' && <GuideDialog c={c} onClose={() => setDialog('')} />}
    </div>
  );
}

function PartsBin(p: { disabled: boolean }) {
  const [q, setQ] = useState('');
  const match = (d: (typeof PART_LIST)[number]) => !q || `${d.label} ${d.help} ${d.category}`.toLowerCase().includes(q.toLowerCase());
  return (
    <div class={`circ-bin${p.disabled ? ' disabled' : ''}`}>
      <input type="search" placeholder="Find a part" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      <div class="bin-list">
        {PART_CATEGORIES.map((cat) => {
          const items = PART_LIST.filter((d) => d.category === cat && match(d));
          if (!items.length) return null;
          return (
            <div key={cat}>
              <div class="bin-cat">{cat}</div>
              <div class="bin-grid">
                {items.map((d) => (
                  <div
                    key={d.type}
                    class="bin-item"
                    title={d.help}
                    draggable={!p.disabled}
                    onDragStart={(e) => e.dataTransfer?.setData('application/x-oex-part', d.type)}
                    onClick={() => {
                      if (p.disabled) return;
                      const c = currentCircuit();
                      const n = c?.parts.length ?? 0;
                      addPart(d.type, 380 + (n % 4) * 60, -120 - Math.floor(n / 4) * 70);
                    }}
                  >
                    <PartThumb type={d.type} />
                    <span>{d.label}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div class="bin-hint muted small">Drag parts onto the breadboard. Click a pin or hole to start a wire. R rotates, Delete removes, Ctrl+D duplicates.</div>
    </div>
  );
}

function Inspector(p: { c: Circuit; running: boolean }) {
  const s = sel.value;
  const c = p.c;
  if (!s) return <div class="circ-inspector muted small">{p.running ? 'Simulating: press buttons and turn dials on the parts; sensors are in “Inputs” below.' : `${BOARDS[c.board].name}${BOARDS[c.board].note ? ` — ${BOARDS[c.board].note}` : ''}`}</div>;
  if (s.kind === 'wire') {
    const w = c.wires.find((x) => x.id === s.id);
    if (!w) return null;
    return (
      <div class="circ-inspector row">
        <b>Wire</b>
        <div class="swatches">
          {WIRE_PALETTE.map((col) => (
            <button key={col} class={`swatch${w.color === col ? ' on' : ''}`} style={{ background: col }} title={colorName(col)} onClick={() => { wireColor.value = col; updateCircuit((cc) => void (cc.wires.find((x) => x.id === w.id)!.color = col)); }} />
          ))}
        </div>
        {!!w.points?.length && <button onClick={() => updateCircuit((cc) => void delete cc.wires.find((x) => x.id === w.id)!.points)}>Straighten</button>}
        <span class="grow" />
        <button class="danger" onClick={removeSelected} disabled={p.running}>Delete</button>
      </div>
    );
  }
  if (s.kind === 'board' || s.kind === 'bb') {
    return (
      <div class="circ-inspector row">
        <b>{s.kind === 'board' ? BOARDS[c.board].name : `Breadboard (${c.breadboard})`}</b>
        <span class="muted small grow">{s.kind === 'board' ? 'Drag to move. Pins: grey GND, orange power; on Arduino boards PWM pins can dim LEDs.' : 'Holes in a numbered column (a–e, f–j) are joined; each + and − rail is joined along its length.'}</span>
        {s.kind === 'bb' && <button class="danger" onClick={removeSelected} disabled={p.running}>Remove</button>}
      </div>
    );
  }
  const part = c.parts.find((x) => x.id === s.id);
  if (!part) return null;
  return <PartInspector c={c} part={part} running={p.running} />;
}

function PartInspector(p: { c: Circuit; part: CircuitPart; running: boolean }) {
  const def = PARTS[p.part.type];
  const used = compiled.value?.used.includes(p.part.id);
  const set = (fn: (x: CircuitPart) => void, key = '') => updateCircuit((cc) => fn(cc.parts.find((x) => x.id === p.part.id)!), key);
  return (
    <div class="circ-inspector row wrap">
      <input class="name" value={p.part.name} disabled={p.running} onChange={(e) => {
        const name = e.currentTarget.value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        if (!name) return;
        if (p.c.parts.some((x) => x.name === name && x.id !== p.part.id)) return toast('Another part has that name', 'warn');
        set((x) => void (x.name = name));
      }} title="Name in programs and code" />
      <span class="muted small">{def.label}</span>
      {def.fields?.map((f) => (
        <label key={f.key} class="row small">
          {f.label}
          <Select value={String(p.part.props[f.key] ?? '')} onChange={(v) => set((x) => void (x.props[f.key] = typeof f.options?.[0]?.[0] === 'number' ? Number(v) : v))} options={(f.options ?? []).map(([v, l]) => [String(v), l] as [string, string])} />
        </label>
      ))}
      <span class="muted small grow">{used === false ? 'Not used by the program yet. ' : ''}{def.help}</span>
      {!p.running && <button title="Rotate (R)" onClick={() => set((x) => void (x.rotation = (((x.rotation + 90) % 360) as CircuitPart['rotation'])))}>⟳</button>}
      {!p.running && <button class="danger" onClick={removeSelected}>Delete</button>}
    </div>
  );
}

function Console(p: { c: Circuit; running: boolean }) {
  const tab = consoleTab.value;
  const comp = compiled.value;
  const r = run.value;
  const [msg, setMsg] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [r.log.length, tab]);
  const issues = [...(comp?.issues ?? []), ...(comp?.notes ?? []).map((n) => ({ ...n, part: undefined }))];
  const order = { error: 0, warn: 1, info: 2 } as const;
  issues.sort((a, b) => order[a.level] - order[b.level]);
  const inputs = p.c.parts.filter((q) => PARTS[q.type]?.sim?.length || PARTS[q.type]?.press || PARTS[q.type]?.toggle);
  return (
    <div class="circ-console">
      <div class="console-tabs">
        {(
          [
            ['checks', `Checks${issues.length ? ` (${issues.length})` : ''}`],
            ['serial', 'Serial monitor'],
            ['inputs', 'Inputs'],
            ['vars', 'Variables'],
            ['scope', 'Scope'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} class={tab === id ? 'on' : ''} onClick={() => (consoleTab.value = id)}>{label}</button>
        ))}
        <span class="grow" />
        {p.running && <span class="pill green">{r.kind === 'sim' ? 'simulating' : r.kind === 'gpio' ? 'GPIO' : 'live test'}{r.running.length ? ` · ${r.running.length} running` : ''}</span>}
      </div>
      <div class="console-body">
        {tab === 'checks' && (
          <div class="checks">
            {!issues.length && <div class="muted">No problems found.</div>}
            {issues.map((i, k) => (
              <div key={k} class={`check ${i.level}`} onClick={() => i.part && (sel.value = { kind: 'part', id: i.part })}>
                <span class="dot" />
                {i.text}
              </div>
            ))}
          </div>
        )}
        {tab === 'serial' && (
          <div class="serial">
            <div class="log" ref={logRef}>
              {r.circuit === p.c.id && r.log.map((l, i) => <div key={i} class={`line ${l.kind}`}>{l.kind === 'emit' ? `→ exhibit: ${l.text}` : l.text}</div>)}
              {!r.log.length && <div class="muted">Printed lines and events show here while the program runs.</div>}
            </div>
            <form class="row" onSubmit={(e) => { e.preventDefault(); const [name, ...rest] = msg.trim().split(/\s+/); if (name) sendMessage(name, rest.join(' ')); setMsg(''); }}>
              <input value={msg} onInput={(e) => setMsg(e.currentTarget.value)} placeholder="Send an event as the exhibit would: name value" disabled={!p.running} />
              <button disabled={!p.running}>Send</button>
            </form>
          </div>
        )}
        {tab === 'inputs' && (
          <div class="inputs">
            {!inputs.length && <div class="muted">No buttons or sensors in this circuit.</div>}
            {inputs.map((part) => {
              const def = PARTS[part.type];
              const inp = inputFor(part);
              return (
                <div key={part.id} class="input-row">
                  <b>{part.name}</b>
                  {(def.press || def.toggle) && (
                    <button
                      class={inp.pressed ? 'blue' : ''}
                      onPointerDown={() => (def.toggle ? setInput(part, 'pressed', inp.pressed ? 0 : 1) : setInput(part, 'pressed', 1))}
                      onPointerUp={() => !def.toggle && setInput(part, 'pressed', 0)}
                      onPointerLeave={() => !def.toggle && inp.pressed && setInput(part, 'pressed', 0)}
                    >
                      {def.toggle ? def.toggle[inp.pressed ? 1 : 0] : part.type === 'touch' ? 'touch' : 'press'}
                    </button>
                  )}
                  {def.sim?.map((s) =>
                    s.options ? (
                      <label key={s.key} class="row small">
                        {s.label}
                        <select value={String(inp[s.key] ?? s.value)} onChange={(e) => setInput(part, s.key, Number(e.currentTarget.value))}>
                          {s.options.map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}
                        </select>
                      </label>
                    ) : (
                      <label key={s.key} class="row small">
                        {s.label}
                        <input type="range" min={s.min} max={s.max} step={s.step} value={inp[s.key] ?? s.value} onInput={(e) => setInput(part, s.key, Number(e.currentTarget.value))} />
                        <span class="num">{inp[s.key] ?? s.value}{s.unit}</span>
                      </label>
                    ),
                  )}
                </div>
              );
            })}
          </div>
        )}
        {tab === 'scope' && <Scope c={p.c} running={p.running && r.kind === 'sim'} />}
        {tab === 'vars' && (
          <table class="circ-table">
            <tbody>
              {Object.entries(r.circuit === p.c.id ? r.vars : {}).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td class="num">{String(v)}</td>
                </tr>
              ))}
              {!Object.keys(r.vars).length && (
                <tr>
                  <td class="muted">Variables show here while the program runs.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
