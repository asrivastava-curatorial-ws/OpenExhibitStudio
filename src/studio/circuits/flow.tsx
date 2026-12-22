// Node flow programs: an event node starts a chain; logic nodes wait, branch, repeat and change
// the value passed along; action nodes light, move and sound things.
import { useRef, useState } from 'preact/hooks';
import type { Circuit, CircuitFlow, FlowNode } from '../../shared/model';
import { FLOW_NODES, flowDef, type FlowDef } from '../../circuits/compile';
import { BOARDS } from '../../circuits/boards';
import { BUILTIN_LED, NOTES, PARTS } from '../../circuits/parts';
import { Field, Num, Select, Text } from '../../ui/kit';
import { newId, updateCircuit } from './model';

const KIND_COLOR: Record<FlowDef['kind'], string> = { event: '#d29922', logic: '#a371f7', action: '#3fb950' };
const W = 176;

function flowOf(c: Circuit): CircuitFlow {
  return c.program.flow ?? { nodes: [], links: [] };
}

function setFlow(fn: (f: CircuitFlow) => void, coalesce = '') {
  updateCircuit((c) => {
    c.program.flow ??= { nodes: [], links: [] };
    fn(c.program.flow);
  }, coalesce);
}

type Opt = [string, string];

function partOpts(c: Circuit, test: (t: string) => boolean, builtin = false): Opt[] {
  const out: Opt[] = builtin && BOARDS[c.board].led ? [[BUILTIN_LED, 'on-board LED']] : [];
  for (const p of c.parts) if (test(p.type)) out.push([p.id, p.name]);
  return out;
}

function readOpts(c: Circuit, withValue = false): Opt[] {
  const out: Opt[] = withValue ? [['value', 'the value passed along']] : [];
  for (const p of c.parts) for (const r of PARTS[p.type]?.reads ?? []) out.push([`${p.id}:${r.prop}`, `${p.name} ${r.label}${r.unit ? ` (${r.unit})` : ''}`]);
  return out;
}

const PART_TEST: Record<string, [(t: string) => boolean, boolean]> = {
  press: [(t) => !!PARTS[t]?.press, false],
  out: [(t) => !!PARTS[t]?.acts?.includes('onoff'), true],
  level: [(t) => t === 'neopixel' || !!PARTS[t]?.acts?.includes('level'), true],
  color: [(t) => !!PARTS[t]?.acts?.includes('color'), false],
  rainbow: [(t) => t === 'neopixel', false],
  angle: [(t) => t === 'servo', false],
  speed: [(t) => t === 'motor', false],
  tone: [(t) => t === 'buzzer', false],
  display: [(t) => t === 'display4' || t === 'lcd', false],
};

function summary(c: Circuit, n: FlowNode): string {
  const p = n.props;
  const part = p.part === BUILTIN_LED ? 'on-board LED' : c.parts.find((q) => q.id === p.part)?.name ?? '';
  const read = (s: string) => (s === 'value' ? 'value' : readOpts(c).find(([k]) => k === s)?.[1] ?? '?');
  const val = () => (p.source === 'value' ? 'the value' : String(p.value ?? ''));
  switch (n.type) {
    case 'every': return `${p.secs} s`;
    case 'press': return `${part || '?'} ${p.what}`;
    case 'threshold': return `${read(p.read)} ${p.dir} ${p.value}`;
    case 'change': return read(p.read);
    case 'message': return `“${p.name}”`;
    case 'wait': return `${p.secs} s`;
    case 'if': return `${read(p.left)} ${p.op} ${p.right}`;
    case 'repeat': return `${p.times} times`;
    case 'map': return `${p.inLow}–${p.inHigh} → ${p.outLow}–${p.outHigh}`;
    case 'random': return `${p.low} to ${p.high}`;
    case 'counter': return `${p.name} + ${p.step}`;
    case 'out': return `${part || '?'} ${p.state}`;
    case 'level': return `${part || '?'} ${val()} %`;
    case 'color': return `${part || '?'} ${p.color}`;
    case 'rainbow': return `${part || '?'} by ${val()}`;
    case 'angle': return `${part || '?'} to ${val()}°`;
    case 'speed': return `${part || '?'} ${val()} %`;
    case 'tone': return `${part || '?'} ${p.freq} Hz, ${p.secs} s`;
    case 'display': return `${val()} on ${part || '?'}`;
    case 'emit': return `“${p.name}” = ${val()}`;
    case 'print': return val();
  }
  return '';
}

function nodeHeight(d: FlowDef | undefined): number {
  return 44 + Math.max(0, (d?.outs.length ?? 1) - 1) * 16;
}

export function FlowEditor(p: { c: Circuit }) {
  const flow = flowOf(p.c);
  const [selected, setSelected] = useState<string | null>(null);
  const [pan, setPan] = useState({ x: 20, y: 20 });
  const [drag, setDrag] = useState<null | { id: string; dx: number; dy: number; x: number; y: number }>(null);
  const [linking, setLinking] = useState<null | { from: string; port: string; x: number; y: number }>(null);
  const svg = useRef<SVGSVGElement>(null);
  const panning = useRef<null | { sx: number; sy: number; ox: number; oy: number }>(null);

  const toLocal = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - pan.x, y: e.clientY - r.top - pan.y };
  };
  const pos = (n: FlowNode) => (drag && drag.id === n.id ? { x: drag.x, y: drag.y } : { x: n.x, y: n.y });
  const outPos = (n: FlowNode, port: string) => {
    const d = flowDef(n.type);
    const i = Math.max(0, d?.outs.indexOf(port) ?? 0);
    const q = pos(n);
    return { x: q.x + W, y: q.y + 24 + i * 16 };
  };

  const add = (type: string) => {
    const d = flowDef(type)!;
    const last = flow.nodes[flow.nodes.length - 1];
    const node: FlowNode = { id: newId('n'), type, x: d.kind === 'event' ? 20 : (last?.x ?? 0) + 220, y: d.kind === 'event' ? 20 + flow.nodes.filter((n) => flowDef(n.type)?.kind === 'event').length * 130 : last?.y ?? 20, props: structuredClone(d.props) };
    const opts = PART_TEST[type];
    if (opts && 'part' in node.props) node.props.part = partOpts(p.c, opts[0], opts[1])[0]?.[0] ?? '';
    if ('read' in node.props) node.props.read = readOpts(p.c)[0]?.[0] ?? '';
    setFlow((f) => {
      f.nodes.push(node);
      // Follow on from the selected node.
      const from = selected && f.nodes.find((n) => n.id === selected);
      if (from && d.kind !== 'event') {
        const port = flowDef(from.type)?.outs[0];
        if (port) f.links.push({ id: newId('l'), from: from.id, port, to: node.id });
        node.x = from.x + 220;
        node.y = from.y;
      }
    });
    setSelected(node.id);
  };

  const onDown = (e: PointerEvent) => {
    const t = e.target as Element;
    const port = t.closest('[data-port]');
    const nodeEl = t.closest('[data-node]');
    const link = t.closest('[data-link]');
    const l = toLocal(e);
    svg.current!.setPointerCapture(e.pointerId);
    if (port) {
      setLinking({ from: port.getAttribute('data-node-id')!, port: port.getAttribute('data-port')!, x: l.x, y: l.y });
      return;
    }
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node')!;
      const n = flow.nodes.find((q) => q.id === id)!;
      setSelected(id);
      setDrag({ id, dx: l.x - n.x, dy: l.y - n.y, x: n.x, y: n.y });
      return;
    }
    if (link) {
      setSelected(link.getAttribute('data-link'));
      return;
    }
    setSelected(null);
    panning.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
  };
  const onMove = (e: PointerEvent) => {
    const l = toLocal(e);
    if (drag) setDrag({ ...drag, x: Math.round((l.x - drag.dx) / 10) * 10, y: Math.round((l.y - drag.dy) / 10) * 10 });
    else if (linking) setLinking({ ...linking, x: l.x, y: l.y });
    else if (panning.current) setPan({ x: panning.current.ox + e.clientX - panning.current.sx, y: panning.current.oy + e.clientY - panning.current.sy });
  };
  const onUp = (e: PointerEvent) => {
    if (drag) {
      const d = drag;
      setFlow((f) => {
        const n = f.nodes.find((q) => q.id === d.id);
        if (n) Object.assign(n, { x: d.x, y: d.y });
      }, 'flow-move');
      setDrag(null);
    }
    if (linking) {
      const l = toLocal(e);
      const target = flow.nodes.find((n) => l.x >= n.x && l.x <= n.x + W && l.y >= n.y && l.y <= n.y + nodeHeight(flowDef(n.type)) && n.id !== linking.from && flowDef(n.type)?.kind !== 'event');
      if (target) {
        const k = linking;
        setFlow((f) => {
          if (!f.links.some((x) => x.from === k.from && x.port === k.port && x.to === target.id)) f.links.push({ id: newId('l'), from: k.from, port: k.port, to: target.id });
        });
      }
      setLinking(null);
    }
    panning.current = null;
  };
  const remove = () => {
    if (!selected) return;
    setFlow((f) => {
      f.nodes = f.nodes.filter((n) => n.id !== selected);
      f.links = f.links.filter((l) => l.id !== selected && l.from !== selected && l.to !== selected);
    });
    setSelected(null);
  };

  const node = flow.nodes.find((n) => n.id === selected);
  return (
    <div class="circ-flow" tabIndex={0} onKeyDown={(e) => (e.key === 'Delete' || e.key === 'Backspace') && !(e.target as HTMLElement).closest('input, select, textarea') && remove()}>
      <div class="flow-palette">
        {(['event', 'logic', 'action'] as const).map((kind) => (
          <div key={kind}>
            <div class="flow-group" style={{ color: KIND_COLOR[kind] }}>{kind === 'event' ? 'Start with' : kind === 'logic' ? 'Then' : 'Do'}</div>
            {FLOW_NODES.filter((d) => d.kind === kind).map((d) => (
              <button key={d.type} class="flow-add" title={d.help} onClick={() => add(d.type)}>
                {d.label}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div class="flow-main">
        <svg ref={svg} class="flow-canvas" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}>
          <g transform={`translate(${pan.x} ${pan.y})`}>
            {flow.links.map((l) => {
              const a = flow.nodes.find((n) => n.id === l.from);
              const b = flow.nodes.find((n) => n.id === l.to);
              if (!a || !b) return null;
              const s = outPos(a, l.port);
              const t = { x: pos(b).x, y: pos(b).y + 16 };
              const d = `M${s.x} ${s.y} C${s.x + 60} ${s.y} ${t.x - 60} ${t.y} ${t.x} ${t.y}`;
              return (
                <g key={l.id} data-link={l.id} class={`flow-link${selected === l.id ? ' selected' : ''}`}>
                  <path d={d} class="hit" />
                  <path d={d} class="line" />
                </g>
              );
            })}
            {linking && (() => {
              const a = flow.nodes.find((n) => n.id === linking.from);
              if (!a) return null;
              const s = outPos(a, linking.port);
              return <path class="flow-link draft" d={`M${s.x} ${s.y} C${s.x + 60} ${s.y} ${linking.x - 60} ${linking.y} ${linking.x} ${linking.y}`} />;
            })()}
            {flow.nodes.map((n) => {
              const d = flowDef(n.type);
              const q = pos(n);
              const h = nodeHeight(d);
              const col = KIND_COLOR[d?.kind ?? 'logic'];
              return (
                <g key={n.id} data-node={n.id} class={`flow-node${selected === n.id ? ' selected' : ''}`} transform={`translate(${q.x} ${q.y})`}>
                  <rect width={W} height={h} rx={6} class="body" />
                  <rect width={W} height={4} rx={2} fill={col} />
                  <text x={10} y={19} class="title">{d?.label ?? n.type}</text>
                  <text x={10} y={35} class="sub">{summary(p.c, n).slice(0, 26)}</text>
                  {d?.kind !== 'event' && <circle cx={0} cy={16} r={5} class="port in" />}
                  {d?.outs.map((port, i) => (
                    <g key={port} data-port={port} data-node-id={n.id}>
                      {d.outs.length > 1 && <text x={W - 10} y={28 + i * 16} class="port-label" text-anchor="end">{port}</text>}
                      <circle cx={W} cy={24 + i * 16} r={6} class="port out" fill={col} />
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
        {!flow.nodes.length && <div class="flow-empty">Start with an event on the left (for example “When pressed”), then add what should happen. Drag from a node’s right-hand dot to another node to connect them.</div>}
        {node && <NodeInspector c={p.c} node={node} onRemove={remove} />}
      </div>
    </div>
  );
}

function NodeInspector(p: { c: Circuit; node: FlowNode; onRemove: () => void }) {
  const n = p.node;
  const d = flowDef(n.type)!;
  const set = (patch: Record<string, any>) => setFlow((f) => Object.assign(f.nodes.find((q) => q.id === n.id)!.props, patch), `flow-${n.id}`);
  const pr = n.props;
  const test = PART_TEST[n.type];
  const source = (label: string, numeric = true) => (
    <div class="grid2">
      <Field label={label}>
        <Select value={pr.source ?? 'fixed'} onChange={(source) => set({ source })} options={[['fixed', 'this value'], ['value', 'the value passed along']]} />
      </Field>
      {pr.source !== 'value' && <Field label="Value">{numeric ? <Num value={Number(pr.value) || 0} onChange={(value) => set({ value })} /> : <Text value={String(pr.value ?? '')} onChange={(value) => set({ value })} />}</Field>}
    </div>
  );
  return (
    <div class="flow-inspector">
      <div class="row">
        <b style={{ color: KIND_COLOR[d.kind] }}>{d.label}</b>
        <span class="muted small grow">{d.help}</span>
        <button class="danger" onClick={p.onRemove}>Delete</button>
      </div>
      <div class="flow-fields">
        {test && (
          <Field label="Part">
            <Select value={pr.part ?? ''} onChange={(part) => set({ part })} options={partOpts(p.c, test[0], test[1]).length ? partOpts(p.c, test[0], test[1]) : [['', '(add a part to the circuit)']]} />
          </Field>
        )}
        {n.type === 'press' && <Field label="When it is"><Select value={pr.what} onChange={(what) => set({ what })} options={[['pressed', 'pressed / on / seen'], ['released', 'released / off']]} /></Field>}
        {(n.type === 'threshold' || n.type === 'change') && <Field label="Reading"><Select value={pr.read ?? ''} onChange={(read) => set({ read })} options={readOpts(p.c).length ? readOpts(p.c) : [['', '(add a dial or sensor)']]} /></Field>}
        {n.type === 'threshold' && (
          <div class="grid2">
            <Field label="Goes"><Select value={pr.dir} onChange={(dir) => set({ dir })} options={[['above', 'above'], ['below', 'below']]} /></Field>
            <Field label="Value"><Num value={Number(pr.value) || 0} onChange={(value) => set({ value })} /></Field>
          </div>
        )}
        {(n.type === 'every' || n.type === 'wait') && <Field label="Seconds"><Num value={Number(pr.secs) || 0} min={0} step={0.1} onChange={(secs) => set({ secs })} /></Field>}
        {(n.type === 'message' || n.type === 'emit') && <Field label="Event name"><Text value={pr.name ?? ''} onChange={(name) => set({ name: name.trim().replace(/\s+/g, '_') })} /></Field>}
        {n.type === 'if' && (
          <div class="grid3">
            <Field label="If"><Select value={pr.left ?? 'value'} onChange={(left) => set({ left })} options={readOpts(p.c, true)} /></Field>
            <Field label="is"><Select value={pr.op ?? '>'} onChange={(op) => set({ op })} options={[['>', 'more than'], ['<', 'less than'], ['==', 'equal to'], ['!=', 'not equal to'], ['>=', 'at least'], ['<=', 'at most']]} /></Field>
            <Field label="Value"><Num value={Number(pr.right) || 0} onChange={(right) => set({ right })} /></Field>
          </div>
        )}
        {n.type === 'repeat' && <Field label="Times"><Num value={Number(pr.times) || 1} min={1} onChange={(times) => set({ times })} /></Field>}
        {n.type === 'map' && (
          <div class="grid2">
            <Field label="From"><div class="row"><Num value={pr.inLow} onChange={(inLow) => set({ inLow })} />–<Num value={pr.inHigh} onChange={(inHigh) => set({ inHigh })} /></div></Field>
            <Field label="To"><div class="row"><Num value={pr.outLow} onChange={(outLow) => set({ outLow })} />–<Num value={pr.outHigh} onChange={(outHigh) => set({ outHigh })} /></div></Field>
          </div>
        )}
        {n.type === 'random' && <div class="grid2"><Field label="From"><Num value={pr.low} onChange={(low) => set({ low })} /></Field><Field label="To"><Num value={pr.high} onChange={(high) => set({ high })} /></Field></div>}
        {n.type === 'counter' && <div class="grid2"><Field label="Counter name"><Text value={pr.name} onChange={(name) => set({ name: name.trim() || 'count' })} /></Field><Field label="Add"><Num value={pr.step} onChange={(step) => set({ step })} /></Field></div>}
        {n.type === 'out' && <Field label="Turn it"><Select value={pr.state} onChange={(state) => set({ state })} options={[['on', 'on'], ['off', 'off'], ['toggle', 'on/off (toggle)']]} /></Field>}
        {n.type === 'level' && source('Level % (brightness, speed)')}
        {n.type === 'rainbow' && source('Shift colours by (°)')}
        {n.type === 'angle' && source('Angle (0–180°)')}
        {n.type === 'speed' && source('Speed (−100 to 100 %)')}
        {n.type === 'display' && (
          <>
            {source('Show', false)}
            <Field label="Line (16×2 displays)"><Select value={String(pr.line ?? 1)} onChange={(line) => set({ line: Number(line) })} options={[['1', '1'], ['2', '2']]} /></Field>
          </>
        )}
        {n.type === 'emit' && source('With')}
        {n.type === 'print' && source('Print', false)}
        {n.type === 'color' && <Field label="Colour"><input type="color" value={pr.color ?? '#ff0000'} onInput={(e) => set({ color: e.currentTarget.value })} /></Field>}
        {n.type === 'tone' && (
          <div class="grid2">
            <Field label="Tone (Hz)"><div class="row"><Num value={pr.freq} min={31} max={20000} onChange={(freq) => set({ freq })} /><Select value="" onChange={(f) => f && set({ freq: Number(f) })} options={[['', 'note…'], ...NOTES.map(([nm, f]) => [String(f), nm] as [string, string])]} /></div></Field>
            <Field label="Seconds"><Num value={pr.secs} min={0} step={0.05} onChange={(secs) => set({ secs })} /></Field>
          </div>
        )}
      </div>
    </div>
  );
}
