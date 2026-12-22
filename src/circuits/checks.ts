// Design checks, the parts list and a step-by-step wiring guide for a circuit.
import type { Circuit } from '../shared/model';
import { BOARDS } from './boards';
import type { Issue } from './lower';
import { holeName, holes, breadboardAt, netlist, pinPos, type Netlist } from './netlist';
import { PARTS } from './parts';

const HEADER_PARTS = new Set(['neopixel', 'servo', 'relay', 'motor', 'display4', 'lcd', 'joystick', 'touch', 'light', 'dht', 'ultrasonic', 'pir']);

/** Problems that do not depend on the program: shorts and loose parts. */
export function designChecks(c: Circuit, nl: Netlist = netlist(c)): Issue[] {
  const out: Issue[] = [];
  for (const n of nl.nets.values()) {
    if (n.gnd && n.vcc !== undefined) out.push({ level: 'error', text: `Short circuit: ${n.vcc} V is wired straight to GND` });
    const supplies = new Set(nl.board.pins.filter((p) => p.kind === 'vcc' && n.keys.includes(`board:${p.id}`)).map((p) => p.volts));
    if (supplies.size > 1) out.push({ level: 'error', text: 'Short circuit: 5 V and 3.3 V are wired together' });
    // Pins the board itself joins (SDA and A4 on an Uno) count once.
    const joined = new Set((nl.board.joined ?? []).map(([, b]) => b));
    const io = n.io.filter((p) => !joined.has(p.id) || !n.io.some((q) => (nl.board.joined ?? []).some(([a, b]) => a === q.id && b === p.id)));
    // Input-only pins (an ExpEYES input measuring an output, an ESP32 GPIO34) can share a net with one output.
    const drivers = io.filter((p) => !p.inOnly);
    if (drivers.length > 1) out.push({ level: 'warn', text: `Pins ${io.map((p) => p.label).join(' and ')} are wired together` });
  }
  for (const p of c.parts) {
    const def = PARTS[p.type];
    if (!def) continue;
    const connected = def.pins.some((pin) => {
      const net = nl.nets.get(nl.netOf(`${p.id}:${pin.id}`));
      return net && net.keys.some((k) => !k.startsWith(`${p.id}:`));
    });
    if (!connected) out.push({ level: 'info', text: `${p.name} is not connected yet`, part: p.id });
  }
  return out;
}

/** Things to buy or take from the kit. */
export function billOfMaterials(c: Circuit): { item: string; qty: number }[] {
  const items = new Map<string, number>();
  const add = (item: string, n = 1) => items.set(item, (items.get(item) ?? 0) + n);
  add(BOARDS[c.board].name);
  if (c.board !== 'rpi') add('USB cable for the board');
  if (c.breadboard !== 'none') add(c.breadboard === 'full' ? 'Breadboard, full size (830 holes)' : 'Breadboard, half size (400 holes)');
  for (const p of c.parts) add(PARTS[p.type]?.bom(p) ?? p.type);
  let mm = 0;
  let mf = 0;
  for (const w of c.wires) {
    const female = [w.a, w.b].some(([part]) => {
      const t = c.parts.find((p) => p.id === part)?.type;
      return (t && HEADER_PARTS.has(t)) || (part === 'board' && c.board === 'rpi');
    });
    if (female) mf++;
    else mm++;
  }
  if (mm) add('Jumper wires, male–male', mm);
  if (mf) add('Jumper wires, male–female', mf);
  return [...items].map(([item, qty]) => ({ item, qty }));
}

function endName(c: Circuit, end: [string, string]): string {
  const [part, pin] = end;
  if (part === 'board') {
    const b = BOARDS[c.board];
    const bp = b.pins.find((p) => p.id === pin);
    return `${b.mark} pin ${bp?.label ?? pin}${bp?.phys ? ` (header pin ${bp.phys})` : ''}`;
  }
  if (part === 'bb') return `breadboard ${holeName(pin)}`;
  const p = c.parts.find((q) => q.id === part);
  const label = PARTS[p?.type ?? '']?.pins.find((q) => q.id === pin)?.label ?? pin;
  return `${p?.name ?? part} ${label}`;
}

/** Step-by-step building instructions. */
export function wiringGuide(c: Circuit): string[] {
  const steps: string[] = [];
  const b = BOARDS[c.board];
  steps.push(`Take the ${b.name}${c.board === 'rpi' ? ' (switched off)' : ' (unplugged from USB)'}${c.breadboard !== 'none' ? ` and a ${c.breadboard}-size breadboard` : ''}.`);
  const holesAt = new Map<string, string>();
  if (c.breadboard !== 'none') for (const h of holes(c.breadboard, breadboardAt(c))) holesAt.set(`${h.x},${h.y}`, h.id);
  for (const p of c.parts) {
    const def = PARTS[p.type];
    if (!def) continue;
    const placed = def.pins.map((pin) => {
      const pos = pinPos(p, pin.id)!;
      return [pin, holesAt.get(`${Math.round(pos.x)},${Math.round(pos.y)}`)] as const;
    });
    const props = def.fields?.map((f) => f.options?.find(([v]) => String(v) === String(p.props[f.key]))?.[1]).filter(Boolean) ?? [];
    const what = `${p.name} (${def.label}${props.length ? `, ${props.join(', ')}` : ''})`;
    if (placed.some(([, h]) => h)) {
      steps.push(`Push ${what} into the breadboard: ${placed.map(([pin, h]) => `${pin.label} in ${h ?? '(not in a hole)'}`).join(', ')}.`);
    } else {
      steps.push(`Put ${what} next to the breadboard.`);
    }
  }
  c.wires.forEach((w, i) => steps.push(`Wire ${i + 1}${w.color ? ` (${colorName(w.color)})` : ''}: ${endName(c, w.a)} → ${endName(c, w.b)}.`));
  steps.push(c.board === 'rpi' ? 'Check every wire, then switch the Raspberry Pi on.' : 'Check every wire, then plug the board into the computer.');
  return steps;
}

const WIRE_COLORS: Record<string, string> = { '#e5484d': 'red', '#1b1f24': 'black', '#3e63dd': 'blue', '#30a46c': 'green', '#f5d90a': 'yellow', '#f76b15': 'orange', '#8e4ec6': 'purple', '#eeeeee': 'white' };

export function colorName(c: string): string {
  return WIRE_COLORS[c.toLowerCase()] ?? c;
}

export const WIRE_PALETTE = Object.keys(WIRE_COLORS);
