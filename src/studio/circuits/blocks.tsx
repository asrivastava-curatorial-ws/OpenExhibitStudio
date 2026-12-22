// Block programming for circuits, with Blockly (vendored, offline). The workspace is saved as
// Blockly JSON in the circuit; src/circuits/compile.ts turns it into the program.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Circuit } from '../../shared/model';
import { BOARDS, EE_READS } from '../../circuits/boards';
import { BUILTIN_LED, NOTES, PARTS } from '../../circuits/parts';
import { currentCircuit, updateCircuit } from './model';

declare global {
  interface Window {
    Blockly?: any;
  }
}

const BASE = '/firmware/blockly/vendor/blockly/';
let loading: Promise<any> | null = null;

function script(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`cannot load ${src}`));
    document.head.appendChild(s);
  });
}

export function loadBlockly(): Promise<any> {
  if (window.Blockly?.inject && window.Blockly?.Blocks?.controls_if) return Promise.resolve(window.Blockly);
  loading ??= (async () => {
    await script(`${BASE}blockly_compressed.js`);
    await script(`${BASE}blocks_compressed.js`);
    await script(`${BASE}msg/en.js`);
    defineBlocks(window.Blockly);
    return window.Blockly;
  })();
  return loading;
}

// ---------------------------------------------------------------- dropdowns from the circuit's parts

type Opt = [string, string];

function partsWith(test: (type: string) => boolean, builtin = false): () => Opt[] {
  return () => {
    const c = currentCircuit();
    const out: Opt[] = [];
    if (builtin && c && BOARDS[c.board].led) out.push(['on-board LED', BUILTIN_LED]);
    for (const p of c?.parts ?? []) if (test(p.type)) out.push([p.name, p.id]);
    return out.length ? out : [['(add a part first)', '']];
  };
}

function readings(): Opt[] {
  const c = currentCircuit();
  const out: Opt[] = [];
  for (const p of c?.parts ?? []) {
    for (const r of PARTS[p.type]?.reads ?? []) {
      if (r.prop === 'pressed' || r.prop === 'on' || r.prop === 'touched' || r.prop === 'motion') continue;
      out.push([`${p.name} ${r.label}${r.unit ? ` (${r.unit})` : ''}`, `${p.id}:${r.prop}`]);
    }
  }
  return out.length ? out : [['(add a dial or sensor)', ':value']];
}

const pressable = (t: string) => !!PARTS[t]?.press;
/** Parts with a level: lights (brightness) and loads (speed or strength). */
const LEVELS = (t: string) => t === 'neopixel' || !!PARTS[t]?.acts?.includes('level');
const ACTS = (a: string) => (t: string) => !!PARTS[t]?.acts?.includes(a as any);
/** Motors, fans, pumps, solenoids and valves (switched through a transistor, MOSFET or relay). */
const LOADS = (t: string) => PARTS[t]?.category === 'Motion' && !!PARTS[t]?.acts?.includes('onoff');

const SWATCHES: [string, string][] = [['red', '#ff0000'], ['orange', '#ff7f00'], ['yellow', '#ffd000'], ['green', '#00c040'], ['cyan', '#00d0d0'], ['blue', '#0040ff'], ['purple', '#8000ff'], ['pink', '#ff40a0'], ['white', '#ffffff'], ['warm white', '#ffc070'], ['off (black)', '#000000']];
function swatch(color: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="22" height="14"><rect width="22" height="14" rx="3" fill="${color}" stroke="#888"/></svg>`)}`;
}

const C = { events: 30, lights: 50, sound: 290, motion: 200, displays: 170, sensors: 120, control: 210, maths: 230, text: 160, exhibit: 0, colours: 330, expeyes: 260 };

function defineBlocks(B: any) {
  const num = (name: string) => ({ type: 'input_value', name, check: 'Number' });
  B.defineBlocksWithJsonArray([
    // Events
    { type: 'ex_on_start', message0: 'when the board starts', message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events, tooltip: 'Runs once at power on. Put a “forever” loop inside for things that repeat.' },
    { type: 'ex_on_press', message0: 'when %1 is %2', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith(pressable) }, { type: 'field_dropdown', name: 'WHAT', options: [['pressed', 'pressed'], ['released', 'released']] }], message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events, tooltip: 'Buttons, switches, touch pads, motion sensors and the joystick button.' },
    { type: 'ex_on_threshold', message0: 'when %1 goes %2 %3', args0: [{ type: 'field_dropdown', name: 'READ', options: readings }, { type: 'field_dropdown', name: 'DIR', options: [['above', 'above'], ['below', 'below']] }, { type: 'field_number', name: 'VALUE', value: 50 }], message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events, tooltip: 'Runs each time the reading crosses the value.' },
    { type: 'ex_on_change', message0: 'when %1 changes', args0: [{ type: 'field_dropdown', name: 'READ', options: readings }], message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events },
    { type: 'ex_on_every', message0: 'every %1 seconds', args0: [{ type: 'field_number', name: 'SECS', value: 1, min: 0.01 }], message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events },
    { type: 'ex_on_message', message0: 'when the exhibit sends %1', args0: [{ type: 'field_input', name: 'NAME', text: 'go' }], message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], colour: C.events, tooltip: 'A rule in the exhibit used “Electronics: send it an event”. The value is in “event value”.' },
    // Lights
    { type: 'ex_switch', message0: 'turn %1 %2', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => ACTS('onoff')(t), true) }, { type: 'field_dropdown', name: 'STATE', options: [['on', 'on'], ['off', 'off'], ['on/off (toggle)', 'toggle']] }], previousStatement: null, nextStatement: null, colour: C.lights },
    { type: 'ex_level', message0: 'set %1 to %2 %%', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith(LEVELS, true) }, num('LEVEL')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.lights, tooltip: 'How bright a light is, or how fast or strong a motor, fan, pump or buzzer motor runs: 0–100 %. It needs a PWM pin (marked ~ on Arduino boards).' },
    { type: 'ex_color', message0: 'set %1 colour to %2', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith(ACTS('color')) }, { type: 'input_value', name: 'COLOR', check: 'Colour' }], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.lights },
    { type: 'ex_pixel', message0: 'set pixel %2 of %1 to %3', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'neopixel') }, num('INDEX'), { type: 'input_value', name: 'COLOR', check: 'Colour' }], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.lights, tooltip: 'Pixels count from 0. Use “show” to light them up.' },
    { type: 'ex_show', message0: '%2 %1', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'neopixel') }, { type: 'field_dropdown', name: 'WHAT', options: [['show', 'show'], ['clear', 'clear']] }], previousStatement: null, nextStatement: null, colour: C.lights },
    { type: 'ex_rainbow', message0: 'rainbow on %1 shifted by %2 °', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'neopixel') }, num('OFFSET')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.lights },
    // Sound
    { type: 'ex_note', message0: 'play note %2 on %1 for %3 s', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'buzzer') }, { type: 'field_dropdown', name: 'NOTE', options: NOTES.map(([n]) => [n, n]) }, num('SECS')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.sound, tooltip: 'Plays the note and waits until it ends.' },
    { type: 'ex_tone', message0: 'play %2 Hz on %1 for %3 s', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'buzzer') }, num('FREQ'), num('SECS')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.sound, tooltip: 'Starts the tone and goes straight on.' },
    { type: 'ex_silence', message0: 'stop the sound on %1', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'buzzer') }], previousStatement: null, nextStatement: null, colour: C.sound },
    // Motion
    { type: 'ex_angle', message0: 'turn %1 to %2 °', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'servo') }, num('ANGLE')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.motion },
    { type: 'ex_speed', message0: 'set %1 speed to %2 %%', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'motor') }, num('SPEED')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.motion, tooltip: '−100 % (backwards) to 100 %.' },
    // Displays
    { type: 'ex_show_text', message0: 'show %2 on %1 line %3', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'display4' || t === 'lcd') }, { type: 'input_value', name: 'VALUE' }, { type: 'field_dropdown', name: 'LINE', options: [['1', '1'], ['2', '2']] }], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.displays, tooltip: 'The line only matters on 16×2 displays.' },
    { type: 'ex_clear_display', message0: 'clear %1', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith((t) => t === 'display4' || t === 'lcd') }], previousStatement: null, nextStatement: null, colour: C.displays },
    // Sensors
    { type: 'ex_read', message0: '%1', args0: [{ type: 'field_dropdown', name: 'READ', options: readings }], output: 'Number', colour: C.sensors },
    { type: 'ex_pressed', message0: '%1 is pressed', args0: [{ type: 'field_dropdown', name: 'PART', options: partsWith(pressable) }], output: 'Boolean', colour: C.sensors, tooltip: 'Also: switch is on, pad is touched, motion is seen.' },
    { type: 'ex_seconds', message0: 'seconds since start', output: 'Number', colour: C.sensors },
    { type: 'ex_msg', message0: 'event value', output: null, colour: C.events, tooltip: 'The value that started this script (the reading, or what the exhibit sent).' },
    // Control
    { type: 'ex_wait', message0: 'wait %1 seconds', args0: [num('SECS')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.control, tooltip: 'Only this script waits; the others carry on.' },
    { type: 'ex_forever', message0: 'forever', message1: '%1', args1: [{ type: 'input_statement', name: 'DO' }], previousStatement: null, colour: C.control },
    { type: 'ex_stop', message0: 'stop this script', previousStatement: null, colour: C.control },
    // Maths
    { type: 'ex_map', message0: 'map %1 from %2 – %3 to %4 – %5', args0: [num('VALUE'), num('FROM_LOW'), num('FROM_HIGH'), num('TO_LOW'), num('TO_HIGH')], inputsInline: true, output: 'Number', colour: C.maths, tooltip: 'Scales a value: a dial (0–100) to a servo angle (0–180), for example.' },
    { type: 'ex_minmax', message0: '%1 of %2 and %3', args0: [{ type: 'field_dropdown', name: 'OP', options: [['smaller', 'MIN'], ['larger', 'MAX']] }, num('A'), num('B')], inputsInline: true, output: 'Number', colour: C.maths },
    // Exhibit
    { type: 'ex_emit', message0: 'tell the exhibit %1 with %2', args0: [{ type: 'field_input', name: 'NAME', text: 'pressed' }, { type: 'input_value', name: 'VALUE' }], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.exhibit, tooltip: 'Starts the exhibit’s rules for “a circuit sends an event”.' },
    { type: 'ex_print', message0: 'print %1', args0: [{ type: 'input_value', name: 'VALUE' }], previousStatement: null, nextStatement: null, colour: C.exhibit, tooltip: 'Shows a line in the serial monitor.' },
    // Colours
    { type: 'ex_colour', message0: '%1', args0: [{ type: 'field_dropdown', name: 'COLOUR', options: SWATCHES.map(([alt, c]) => [{ src: swatch(c), width: 22, height: 14, alt }, c]) }], output: 'Colour', colour: C.colours },
    { type: 'ex_rgb', message0: 'colour red %1 green %2 blue %3', args0: [num('R'), num('G'), num('B')], inputsInline: true, output: 'Colour', colour: C.colours, tooltip: 'Each 0–255.' },
    { type: 'ex_hue', message0: 'colour of hue %1 °', args0: [num('HUE')], inputsInline: true, output: 'Colour', colour: C.colours, tooltip: '0 red, 120 green, 240 blue.' },
    // ExpEYES-17 / SEELab3
    { type: 'ee_set', message0: 'set %1 to %2 V', args0: [{ type: 'field_dropdown', name: 'OUT', options: [['PV1', 'PV1'], ['PV2', 'PV2']] }, num('VALUE')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.expeyes, tooltip: 'PV1: −5 to 5 V, PV2: −3.3 to 3.3 V.' },
    { type: 'ee_wave', message0: 'set %1 to %2 Hz', args0: [{ type: 'field_dropdown', name: 'OUT', options: [['WG (sine)', 'WG'], ['SQ1 (square)', 'SQ1']] }, num('VALUE')], inputsInline: true, previousStatement: null, nextStatement: null, colour: C.expeyes, tooltip: 'WG: 5 Hz–5 kHz sine; SQ1: 4 Hz–10 MHz square. 0 switches it off.' },
    { type: 'ee_amp', message0: 'set WG amplitude to %1', args0: [{ type: 'field_dropdown', name: 'LEVEL', options: [['3 V', '2'], ['1 V', '1'], ['80 mV', '0']] }], previousStatement: null, nextStatement: null, colour: C.expeyes },
    { type: 'ee_switch', message0: 'turn %1 %2', args0: [{ type: 'field_dropdown', name: 'OUT', options: [['OD1 (0 / 5 V)', 'OD1'], ['CCS (current source)', 'CCS']] }, { type: 'field_dropdown', name: 'STATE', options: [['on', 'on'], ['off', 'off']] }], previousStatement: null, nextStatement: null, colour: C.expeyes },
    { type: 'ee_read', message0: '%1', args0: [{ type: 'field_dropdown', name: 'READ', options: EE_READS.map(([id, label, unit]) => [`${label}${unit ? ` (${unit})` : ''}`, id]) }], output: 'Number', colour: C.expeyes, tooltip: 'Read about ten times a second while the program runs.' },
  ]);
}

const n = (name: string, v: number) => ({ [name]: { shadow: { type: 'math_number', fields: { NUM: v } } } });
const colour = (name: string, c = '#ff0000') => ({ [name]: { shadow: { type: 'ex_colour', fields: { COLOUR: c } } } });

function toolbox(c: Circuit) {
  const has = (test: (t: string) => boolean) => c.parts.some((p) => test(p.type));
  const cat = (name: string, colour: number, contents: any[]) => ({ kind: 'category', name, colour, contents: contents.filter(Boolean) });
  const b = (type: string, inputs: Record<string, any> = {}, fields: Record<string, any> = {}) => ({ kind: 'block', type, inputs, fields });
  const led = BOARDS[c.board].led;
  return {
    kind: 'categoryToolbox',
    contents: [
      cat('Events', C.events, [b('ex_on_start'), has(pressable) && b('ex_on_press'), (has((t) => !!PARTS[t]?.reads?.some((r) => r.unit))) && b('ex_on_threshold'), has((t) => !!PARTS[t]?.reads?.some((r) => r.unit)) && b('ex_on_change'), b('ex_on_every'), b('ex_on_message'), b('ex_msg')]),
      cat('Lights', C.lights, [
        (led || has(ACTS('onoff'))) && b('ex_switch'),
        (led || has(LEVELS)) && b('ex_level', n('LEVEL', 50)),
        has(ACTS('color')) && b('ex_color', colour('COLOR')),
        has((t) => t === 'neopixel') && b('ex_pixel', { ...n('INDEX', 0), ...colour('COLOR', '#0040ff') }),
        has((t) => t === 'neopixel') && b('ex_show'),
        has((t) => t === 'neopixel') && b('ex_rainbow', n('OFFSET', 0)),
      ]),
      has((t) => t === 'buzzer') && cat('Sound', C.sound, [b('ex_note', n('SECS', 0.25)), b('ex_tone', { ...n('FREQ', 440), ...n('SECS', 0.2) }), b('ex_silence')]),
      has((t) => t === 'servo' || t === 'motor' || LOADS(t)) && cat('Motion', C.motion, [has((t) => t === 'servo') && b('ex_angle', n('ANGLE', 90)), has((t) => t === 'motor') && b('ex_speed', n('SPEED', 100)), has(LOADS) && b('ex_switch'), has(LOADS) && b('ex_level', n('LEVEL', 50))]),
      has((t) => t === 'display4' || t === 'lcd') && cat('Displays', C.displays, [b('ex_show_text', { VALUE: { shadow: { type: 'text', fields: { TEXT: 'Hello' } } } }), b('ex_clear_display')]),
      c.board === 'expeyes' && cat('ExpEYES', C.expeyes, [b('ee_set', n('VALUE', 2.5)), b('ee_wave', n('VALUE', 500)), b('ee_amp'), b('ee_switch'), b('ee_read')]),
      cat('Sensors', C.sensors, [has((t) => !!PARTS[t]?.reads?.some((r) => r.unit)) && b('ex_read'), has(pressable) && b('ex_pressed'), b('ex_seconds')]),
      cat('Control', C.control, [b('ex_wait', n('SECS', 1)), b('ex_forever'), b('controls_repeat_ext', n('TIMES', 3)), b('controls_if'), { kind: 'block', type: 'controls_if', extraState: { hasElse: true } }, b('controls_whileUntil'), b('controls_for', { ...n('FROM', 1), ...n('TO', 10), ...n('BY', 1) }), b('ex_stop')]),
      cat('Maths', C.maths, [
        b('math_number'), b('math_arithmetic', { ...n('A', 1), ...n('B', 1) }), b('ex_map', { ...n('VALUE', 50), ...n('FROM_LOW', 0), ...n('FROM_HIGH', 100), ...n('TO_LOW', 0), ...n('TO_HIGH', 180) }),
        b('math_random_int', { ...n('FROM', 1), ...n('TO', 6) }), b('math_round', n('NUM', 3.1)), b('math_modulo', { ...n('DIVIDEND', 10), ...n('DIVISOR', 3) }), b('math_constrain', { ...n('VALUE', 50), ...n('LOW', 0), ...n('HIGH', 100) }), b('ex_minmax', { ...n('A', 1), ...n('B', 2) }), b('math_single', n('NUM', 9)), b('math_trig', n('NUM', 45)),
        b('logic_compare'), b('logic_operation'), b('logic_negate'), b('logic_boolean'),
      ]),
      cat('Text', C.text, [b('text'), b('text_join')]),
      { kind: 'category', name: 'Variables', colour: 330, custom: 'VARIABLE' },
      cat('Colours', C.colours, [b('ex_colour'), b('ex_rgb', { ...n('R', 255), ...n('G', 128), ...n('B', 0) }), b('ex_hue', n('HUE', 200))]),
      cat('Exhibit', C.exhibit, [b('ex_emit', { VALUE: { shadow: { type: 'math_number', fields: { NUM: 1 } } } }), b('ex_print', { VALUE: { shadow: { type: 'text', fields: { TEXT: 'hello' } } } })]),
    ].filter(Boolean),
  };
}

let theme: any = null;

/** The Blockly editor for one circuit. */
export function BlocksEditor(p: { c: Circuit }) {
  const host = useRef<HTMLDivElement>(null);
  const ws = useRef<any>(null);
  const [error, setError] = useState('');
  const lastJson = useRef('');
  const partsKey = JSON.stringify([p.c.board, p.c.parts.map((q) => [q.id, q.type, q.name])]);

  useEffect(() => {
    let disposed = false;
    loadBlockly()
      .then((B) => {
        if (disposed || !host.current) return;
        theme ??= B.Theme.defineTheme('oex-dark', {
          base: B.Themes.Classic,
          componentStyles: {
            workspaceBackgroundColour: '#0d1117', toolboxBackgroundColour: '#161b22', toolboxForegroundColour: '#c9d1d9', flyoutBackgroundColour: '#1c2128', flyoutForegroundColour: '#c9d1d9', flyoutOpacity: 0.97,
            scrollbarColour: '#30363d', insertionMarkerColour: '#58a6ff', markerColour: '#58a6ff', cursorColour: '#58a6ff', selectedGlowColour: '#58a6ff',
          },
          fontStyle: { family: "'JetBrains Mono', monospace", size: 11 },
        });
        const w = B.inject(host.current, {
          toolbox: toolbox(p.c), theme, renderer: 'zelos', media: `${BASE}media/`, trashcan: true, sounds: false,
          grid: { spacing: 24, length: 2, colour: '#21262d', snap: true }, zoom: { controls: true, wheel: true, startScale: 0.72, maxScale: 2, minScale: 0.3 }, move: { scrollbars: true, drag: true, wheel: false },
        });
        ws.current = w;
        const json = p.c.program.blocks;
        if (json) {
          try {
            B.serialization.workspaces.load(json, w);
          } catch (e) {
            setError(`Some blocks could not be loaded: ${(e as Error).message}`);
          }
        }
        lastJson.current = JSON.stringify(B.serialization.workspaces.save(w));
        w.addChangeListener((e: any) => {
          if (e.isUiEvent || w.isDragging()) return;
          const j = B.serialization.workspaces.save(w);
          const s = JSON.stringify(j);
          if (s === lastJson.current) return;
          lastJson.current = s;
          updateCircuit((c) => void (c.program.blocks = j), 'circuit-blocks');
        });
      })
      .catch((e) => setError(`Blockly could not load: ${(e as Error).message}`));
    return () => {
      disposed = true;
      ws.current?.dispose();
      ws.current = null;
    };
  }, [p.c.id]);

  // New parts: refresh the toolbox and the part names shown in blocks.
  useEffect(() => {
    const w = ws.current;
    if (!w) return;
    w.updateToolbox(toolbox(p.c));
    for (const b of w.getAllBlocks(false)) {
      for (const input of b.inputList) {
        for (const f of input.fieldRow) {
          if (f.name === 'PART' || f.name === 'READ') {
            try {
              f.setValue(f.getValue());
              f.forceRerender?.();
            } catch {
              /* keep the old text */
            }
          }
        }
      }
    }
  }, [partsKey]);

  // Undo in Studio replaces the program: reload when the saved JSON differs from the editor.
  useEffect(() => {
    const w = ws.current;
    const B = window.Blockly;
    if (!w || !B) return;
    const s = JSON.stringify(p.c.program.blocks ?? null);
    if (s !== lastJson.current && p.c.program.blocks) {
      lastJson.current = s;
      B.Events.disable();
      try {
        B.serialization.workspaces.load(p.c.program.blocks, w);
      } finally {
        B.Events.enable();
      }
    }
  }, [p.c.program.blocks]);

  // Blockly needs to know when its box changes size.
  useEffect(() => {
    const ro = new ResizeObserver(() => ws.current && window.Blockly?.svgResize(ws.current));
    if (host.current) ro.observe(host.current);
    return () => ro.disconnect();
  }, []);

  return (
    <div class="circ-blocks">
      {error && <div class="circ-error">{error}</div>}
      <div ref={host} class="circ-blockly" />
    </div>
  );
}
