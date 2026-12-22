// The diagram editor: flowcharts, org charts, mind maps and free diagrams. Shapes from the library, connectors
// drawn from a shape's side to another shape (they follow when shapes move), shapes added next to the selected
// one already joined to it (Ctrl + arrow keys), arranging in one click, themes, and export to PDF, SVG and PNG.

import { useEffect, useRef, useState } from 'preact/hooks';
import { signal, effect } from '@preact/signals';
import { newId } from '../../shared/model';
import { THEMES, type Diagram, type DNode, type DEdge, type DShape, type DSide, type XY } from '../../shared/planner';
import { drawDiagram } from '../../planner/draw';
import { edgeRoute, port, arrange, addNext, SHAPE_SIZE } from '../../planner/diagram';
import { closestOnSeg } from '../../planner/geom';
import { Select, Num } from '../../ui/kit';
import { assetUrl } from '../../shared/api';
import { doc } from '../state';
import { diagram, change, sel, screenLook } from './state';
import { exportDiagram } from './print';

const LIBRARY: [string, [DShape, string][]][] = [
  ['Flowchart', [['terminator', 'Start / end'], ['process', 'Step'], ['decision', 'Decision'], ['data', 'Input / output'], ['document', 'Document'], ['database', 'Data store'], ['manual', 'Manual input'], ['predefined', 'Sub-process'], ['delay', 'Wait'], ['display', 'Display']]],
  ['People', [['card', 'Card (name, role)'], ['person', 'Person']]],
  ['Shapes', [['circle', 'Circle'], ['ellipse', 'Ellipse'], ['hexagon', 'Hexagon'], ['triangle', 'Triangle'], ['cloud', 'Cloud'], ['note', 'Note'], ['text', 'Text']]],
  ['Structure', [['lane', 'Swimlane'], ['container', 'Group box']]],
];

const editing = signal<string | null>(null);
const pictures = new Map<string, HTMLImageElement | null>();
const picRev = signal(0);
function pictureOf(id: string): HTMLImageElement | null {
  if (!pictures.has(id)) {
    pictures.set(id, null);
    const a = doc.value?.assets[id];
    if (a) { const i = new Image(); i.onload = () => { pictures.set(id, i); picRev.value++; }; i.src = assetUrl(a); }
  }
  return pictures.get(id) ?? null;
}

function addNode(shape: DShape, at?: XY) {
  const d = diagram.value!;
  const [w, h] = SHAPE_SIZE[shape] ?? [150, 64];
  const c = at ?? view?.centre() ?? [200, 200];
  const n: DNode = { id: newId('N'), shape, x: Math.round(c[0] - w / 2), y: Math.round(c[1] - h / 2), w, h, text: shape === 'card' ? 'Name' : shape === 'lane' ? 'Lane' : shape === 'container' ? 'Group' : '' , ...(shape === 'card' ? { sub: 'Role' } : {}) };
  // Lanes and containers go behind.
  change<Diagram>((x) => void (shape === 'lane' || shape === 'container' ? x.nodes.unshift(n) : x.nodes.push(n)));
  sel.value = [n.id];
  if (shape !== 'lane' && shape !== 'container') editing.value = n.id;
}

function grow(side: DSide) {
  const d = diagram.value;
  const from = d?.nodes.find((n) => sel.value.length === 1 && n.id === sel.value[0]);
  if (!d || !from || from.shape === 'lane' || from.shape === 'container') return;
  const shape: DShape = d.type === 'org' ? 'card' : from.shape === 'terminator' || from.shape === 'decision' ? 'process' : from.shape;
  const { node, edge } = addNext(d, from, side, shape, shape === 'card' ? 'Name' : '');
  if (shape === 'card') node.sub = 'Role';
  change<Diagram>((x) => { x.nodes.push(node); x.edges.push(edge); });
  sel.value = [node.id];
  editing.value = node.id;
}

function deleteSel() {
  const ids = new Set(sel.value);
  change<Diagram>((x) => {
    x.nodes = x.nodes.filter((n) => !ids.has(n.id));
    x.edges = x.edges.filter((e) => !ids.has(e.id) && !ids.has(e.from) && !ids.has(e.to));
  });
  sel.value = [];
}

class DiagramView {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  ox = -40;
  oy = -40;
  k = 1;
  hover: string | null = null;
  private raf = 0;
  drag: { from: XY; orig: Map<string, DNode>; key: string; resize?: string } | null = null;
  link: { from: string; side: DSide; at: XY } | null = null;
  pan: { x: number; y: number; ox: number; oy: number } | null = null;
  box: XY | null = null;
  cursor: XY = [0, 0];
  constructor(public el: HTMLElement) {
    this.c = document.createElement('canvas');
    this.c.className = 'pl-canvas';
    el.appendChild(this.c);
    this.g = this.c.getContext('2d')!;
    this.c.addEventListener('pointerdown', (e) => this.down(e));
    this.c.addEventListener('pointermove', (e) => this.move(e));
    this.c.addEventListener('pointerup', (e) => this.up(e));
    this.c.addEventListener('dblclick', (e) => { const n = this.nodeAt(this.toWorld(e)); if (n) editing.value = n.id; });
    this.c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const w = this.toWorld(e);
      this.k = Math.min(4, Math.max(0.15, this.k * Math.exp(-e.deltaY * 0.0015)));
      const r = this.c.getBoundingClientRect();
      this.ox = w[0] - (e.clientX - r.left) / this.k;
      this.oy = w[1] - (e.clientY - r.top) / this.k;
      this.draw();
    }, { passive: false });
    this.c.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  get d() { return diagram.value; }
  centre(): XY { const r = this.el.getBoundingClientRect(); return [this.ox + r.width / 2 / this.k, this.oy + r.height / 2 / this.k]; }
  toWorld(e: { clientX: number; clientY: number }): XY { const r = this.c.getBoundingClientRect(); return [(e.clientX - r.left) / this.k + this.ox, (e.clientY - r.top) / this.k + this.oy]; }
  toScreen(p: XY): XY { return [(p[0] - this.ox) * this.k, (p[1] - this.oy) * this.k]; }
  resize() {
    const r = this.el.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    this.c.width = Math.max(10, Math.round(r.width * dpr));
    this.c.height = Math.max(10, Math.round(r.height * dpr));
    this.c.style.width = `${r.width}px`;
    this.c.style.height = `${r.height}px`;
    this.draw();
  }
  fit() {
    const d = this.d;
    if (!d?.nodes.length) return;
    const x0 = Math.min(...d.nodes.map((n) => n.x)), y0 = Math.min(...d.nodes.map((n) => n.y)), x1 = Math.max(...d.nodes.map((n) => n.x + n.w)), y1 = Math.max(...d.nodes.map((n) => n.y + n.h));
    const r = this.el.getBoundingClientRect();
    this.k = Math.min(1.5, (r.width - 80) / (x1 - x0 || 1), (r.height - 80) / (y1 - y0 || 1));
    this.ox = (x0 + x1) / 2 - r.width / 2 / this.k;
    this.oy = (y0 + y1) / 2 - r.height / 2 / this.k;
    this.draw();
  }
  draw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  nodeAt(p: XY, flowOnly = false): DNode | null {
    const d = this.d;
    if (!d) return null;
    for (let i = d.nodes.length - 1; i >= 0; i--) {
      const n = d.nodes[i];
      if (flowOnly && (n.shape === 'lane' || n.shape === 'container')) continue;
      if (p[0] >= n.x && p[0] <= n.x + n.w && p[1] >= n.y && p[1] <= n.y + n.h) {
        // Lanes and containers are picked by their edge or title, so shapes inside them can be.
        if ((n.shape === 'lane' || n.shape === 'container') && p[0] > n.x + 40 && p[1] > n.y + 28 && p[0] < n.x + n.w - 8 && p[1] < n.y + n.h - 8) continue;
        return n;
      }
    }
    return null;
  }
  edgeAt(p: XY): DEdge | null {
    const d = this.d;
    if (!d) return null;
    for (const e of d.edges) {
      const r = edgeRoute(d, e);
      for (let i = 1; i < r.length; i++) if (closestOnSeg(p, r[i - 1], r[i]).d < 6 / this.k) return e;
    }
    return null;
  }
  /** The side handle of a node under the pointer (to draw a connector from). */
  portAt(p: XY): { n: DNode; side: DSide } | null {
    const d = this.d;
    if (!d) return null;
    const cand = d.nodes.filter((n) => (n.id === this.hover || sel.value.includes(n.id)) && n.shape !== 'lane' && n.shape !== 'container' && n.shape !== 'text');
    for (const n of cand) for (const side of ['top', 'right', 'bottom', 'left'] as DSide[]) {
      const q = port(n, side);
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 8 / this.k) return { n, side };
    }
    return null;
  }
  private render() {
    const g = this.g, d = this.d, dpr = devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const th = THEMES[d?.theme ?? 'Night'] ?? THEMES.Night;
    g.fillStyle = d?.theme === 'Night' ? '#0d1117' : '#f6f8fa';
    g.fillRect(0, 0, this.c.width, this.c.height);
    if (!d) return;
    g.setTransform(dpr * this.k, 0, 0, dpr * this.k, -this.ox * this.k * dpr, -this.oy * this.k * dpr);
    // A dot grid.
    g.fillStyle = d.theme === 'Night' ? 'rgba(139,148,158,0.18)' : 'rgba(87,96,106,0.18)';
    const r = this.el.getBoundingClientRect();
    if (this.k > 0.35) for (let x = Math.floor(this.ox / 20) * 20; x < this.ox + r.width / this.k; x += 20) for (let y = Math.floor(this.oy / 20) * 20; y < this.oy + r.height / this.k; y += 20) g.fillRect(x - 0.75 / this.k, y - 0.75 / this.k, 1.5 / this.k, 1.5 / this.k);
    void picRev.value;
    drawDiagram(g, d, { ...screenLook(this.k), selected: new Set(sel.value), hover: this.hover }, pictureOf);
    const px = (n: number) => n / this.k;
    // Side handles of the hovered or selected node.
    for (const n of d.nodes) {
      if ((n.id !== this.hover && !sel.value.includes(n.id)) || n.shape === 'lane' || n.shape === 'container' || n.shape === 'text') continue;
      for (const side of ['top', 'right', 'bottom', 'left'] as DSide[]) {
        const q = port(n, side);
        g.beginPath();
        g.arc(q[0], q[1], px(4.5), 0, Math.PI * 2);
        g.fillStyle = '#1f6feb';
        g.fill();
      }
    }
    // The resize handle of the one selected node.
    const one = sel.value.length === 1 ? d.nodes.find((n) => n.id === sel.value[0]) : null;
    if (one) { g.fillStyle = '#ffffff'; g.strokeStyle = '#1f6feb'; g.lineWidth = px(1.5); g.fillRect(one.x + one.w - px(4), one.y + one.h - px(4), px(8), px(8)); g.strokeRect(one.x + one.w - px(4), one.y + one.h - px(4), px(8), px(8)); }
    if (this.link) {
      const a = port(d.nodes.find((n) => n.id === this.link!.from)!, this.link.side);
      g.strokeStyle = '#1f6feb';
      g.setLineDash([px(5), px(4)]);
      g.lineWidth = px(1.5);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(this.link.at[0], this.link.at[1]); g.stroke();
      g.setLineDash([]);
    }
    if (this.box) { g.strokeStyle = th.stroke; g.setLineDash([px(4), px(3)]); g.lineWidth = px(1); g.strokeRect(Math.min(this.box[0], this.cursor[0]), Math.min(this.box[1], this.cursor[1]), Math.abs(this.cursor[0] - this.box[0]), Math.abs(this.cursor[1] - this.box[1])); g.setLineDash([]); }
  }
  private down(e: PointerEvent) {
    const d = this.d;
    if (!d) return;
    this.c.setPointerCapture(e.pointerId);
    if (e.button !== 0) { this.pan = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy }; return; }
    editing.value = null;
    const w = this.toWorld(e);
    const pt = this.portAt(w);
    if (pt) { this.link = { from: pt.n.id, side: pt.side, at: w }; return; }
    const one = sel.value.length === 1 ? d.nodes.find((n) => n.id === sel.value[0]) : null;
    if (one && Math.abs(w[0] - (one.x + one.w)) < 7 / this.k && Math.abs(w[1] - (one.y + one.h)) < 7 / this.k) {
      this.drag = { from: w, orig: new Map([[one.id, { ...one }]]), key: newId('rs'), resize: one.id };
      return;
    }
    const n = this.nodeAt(w);
    if (n) {
      if (e.shiftKey) sel.value = sel.value.includes(n.id) ? sel.value.filter((x) => x !== n.id) : [...sel.value, n.id];
      else if (!sel.value.includes(n.id)) sel.value = [n.id];
      // Moving a lane or container moves what is inside it.
      const moving = new Map<string, DNode>();
      for (const id of sel.value) {
        const m = d.nodes.find((x) => x.id === id);
        if (!m) continue;
        moving.set(m.id, { ...m });
        if (m.shape === 'lane' || m.shape === 'container') for (const c of d.nodes) if (c.id !== m.id && c.x >= m.x && c.y >= m.y && c.x + c.w <= m.x + m.w && c.y + c.h <= m.y + m.h) moving.set(c.id, { ...c });
      }
      this.drag = { from: w, orig: moving, key: newId('mv') };
      return;
    }
    const ed = this.edgeAt(w);
    if (ed) { sel.value = [ed.id]; this.draw(); return; }
    if (!e.shiftKey) sel.value = [];
    this.box = w;
    this.cursor = w;
    this.draw();
  }
  private move(e: PointerEvent) {
    if (this.pan) { this.ox = this.pan.ox - (e.clientX - this.pan.x) / this.k; this.oy = this.pan.oy - (e.clientY - this.pan.y) / this.k; this.draw(); return; }
    const w = this.toWorld(e);
    this.cursor = w;
    if (this.link) { this.link.at = w; this.draw(); return; }
    if (this.drag) {
      const dx = w[0] - this.drag.from[0], dy = w[1] - this.drag.from[1];
      const snap = (v: number) => (e.altKey ? v : Math.round(v / 10) * 10);
      const dr = this.drag;
      if (dr.resize) {
        const o = dr.orig.get(dr.resize)!;
        change<Diagram>((x) => { const n = x.nodes.find((y) => y.id === o.id); if (n) { n.w = Math.max(30, snap(o.w + dx)); n.h = Math.max(20, snap(o.h + dy)); } }, dr.key);
      } else change<Diagram>((x) => { for (const n of x.nodes) { const o = dr.orig.get(n.id); if (o) { n.x = snap(o.x + dx); n.y = snap(o.y + dy); } } }, dr.key);
      return;
    }
    const h = this.nodeAt(w)?.id ?? this.edgeAt(w)?.id ?? null;
    if (h !== this.hover) { this.hover = h; this.draw(); }
    if (this.box) this.draw();
  }
  private up(e: PointerEvent) {
    const d = this.d;
    this.pan = null;
    if (this.link && d) {
      const to = this.nodeAt(this.toWorld(e), true);
      if (to && to.id !== this.link.from) {
        const edge: DEdge = { id: newId('E'), from: this.link.from, to: to.id, fromSide: this.link.side, style: d.type === 'mind' ? 'curved' : 'orthogonal', arrow: d.type === 'org' || d.type === 'mind' ? 'none' : 'end' };
        change<Diagram>((x) => void x.edges.push(edge));
        sel.value = [edge.id];
      }
      this.link = null;
      this.draw();
      return;
    }
    if (this.box && d) {
      const a = this.box, b = this.toWorld(e);
      const lo = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      if (hi[0] - lo[0] > 3 || hi[1] - lo[1] > 3) sel.value = d.nodes.filter((n) => n.x >= lo[0] && n.y >= lo[1] && n.x + n.w <= hi[0] && n.y + n.h <= hi[1]).map((n) => n.id);
      this.box = null;
    }
    this.drag = null;
    this.draw();
  }
}

let view: DiagramView | null = null;

function NodeProps(p: { n: DNode; d: Diagram }) {
  const { n, d } = p;
  const set = (patch: Partial<DNode>, co = `dn-${n.id}`) => change<Diagram>((x) => { const y = x.nodes.find((z) => z.id === n.id); if (y) Object.assign(y, patch); }, co);
  const pics = Object.values(doc.value?.assets ?? {}).filter((a) => a.kind === 'image');
  return (
    <>
      <h4>Shape</h4>
      <label class="pl-row"><span>Text</span><textarea rows={2} value={n.text} onInput={(e) => set({ text: e.currentTarget.value })} /></label>
      {(n.shape === 'card' || n.shape === 'person') && <label class="pl-row"><span>Role</span><input value={n.sub ?? ''} onInput={(e) => set({ sub: e.currentTarget.value || undefined })} /></label>}
      <label class="pl-row"><span>Shape</span><Select value={n.shape} options={LIBRARY.flatMap(([, l]) => l)} onChange={(v) => set({ shape: v })} /></label>
      <label class="pl-row"><span>Width</span><Num value={n.w} min={20} onChange={(v) => set({ w: Math.round(v) })} /></label>
      <label class="pl-row"><span>Height</span><Num value={n.h} min={20} onChange={(v) => set({ h: Math.round(v) })} /></label>
      <label class="pl-row"><span>Fill</span><input type="color" value={n.fill ?? THEMES[d.theme]?.fill ?? '#161b22'} onInput={(e) => set({ fill: e.currentTarget.value })} /></label>
      <label class="pl-row"><span>Outline</span><input type="color" value={n.stroke ?? THEMES[d.theme]?.stroke ?? '#58a6ff'} onInput={(e) => set({ stroke: e.currentTarget.value })} /></label>
      <label class="pl-row"><span>Text colour</span><input type="color" value={n.color ?? THEMES[d.theme]?.text ?? '#e6edf3'} onInput={(e) => set({ color: e.currentTarget.value })} /></label>
      {(n.fill || n.stroke || n.color) && <button class="small ghost" onClick={() => set({ fill: undefined, stroke: undefined, color: undefined })}>Theme colours</button>}
      {(n.shape === 'card' || n.shape === 'person') && <label class="pl-row"><span>Picture</span><Select value={n.picture ?? ''} options={[['', '—'], ...pics.map((a) => [a.id, a.name] as [string, string])]} onChange={(v) => set({ picture: v || undefined })} /></label>}
      <div class="pl-actions">
        <button class="small" title="Ctrl+↓" onClick={() => grow('bottom')}>＋ Below</button><button class="small" title="Ctrl+→" onClick={() => grow('right')}>＋ Right</button>
        <button class="small" title="Ctrl+←" onClick={() => grow('left')}>＋ Left</button><button class="small" title="Ctrl+↑" onClick={() => grow('top')}>＋ Above</button>
      </div>
    </>
  );
}

function EdgeProps(p: { e: DEdge }) {
  const { e } = p;
  const set = (patch: Partial<DEdge>, co = `de-${e.id}`) => change<Diagram>((x) => { const y = x.edges.find((z) => z.id === e.id); if (y) Object.assign(y, patch); }, co);
  const sides: [string, string][] = [['', 'Automatic'], ['top', 'Top'], ['right', 'Right'], ['bottom', 'Bottom'], ['left', 'Left']];
  return (
    <>
      <h4>Connector</h4>
      <label class="pl-row"><span>Label</span><input value={e.label ?? ''} onInput={(ev) => set({ label: ev.currentTarget.value || undefined })} /></label>
      <label class="pl-row"><span>Route</span><Select value={e.style} options={[['orthogonal', 'Square corners'], ['straight', 'Straight'], ['curved', 'Curved']]} onChange={(v) => set({ style: v })} /></label>
      <label class="pl-row"><span>Arrows</span><Select value={e.arrow} options={[['end', 'At the end'], ['both', 'Both ends'], ['none', 'None']]} onChange={(v) => set({ arrow: v })} /></label>
      <label class="pl-row"><span>Dashed</span><input type="checkbox" checked={!!e.dashed} onChange={(ev) => set({ dashed: ev.currentTarget.checked || undefined })} /></label>
      <label class="pl-row"><span>Leaves from</span><Select value={e.fromSide ?? ''} options={sides} onChange={(v) => set({ fromSide: (v || undefined) as DSide })} /></label>
      <label class="pl-row"><span>Arrives at</span><Select value={e.toSide ?? ''} options={sides} onChange={(v) => set({ toSide: (v || undefined) as DSide })} /></label>
      <label class="pl-row"><span>Colour</span><input type="color" value={e.color ?? '#8b949e'} onInput={(ev) => set({ color: ev.currentTarget.value })} /></label>
      <button class="small ghost" onClick={() => change<Diagram>((x) => { const y = x.edges.find((z) => z.id === e.id); if (y) { const f = y.from; y.from = y.to; y.to = f; const s = y.fromSide; y.fromSide = y.toSide; y.toSide = s; } })}>Turn round</button>
    </>
  );
}

/** The text of a shape, edited where it is. */
function TextEditor(p: { d: Diagram }) {
  const n = p.d.nodes.find((x) => x.id === editing.value);
  const ref = useRef<HTMLTextAreaElement>(null);
  // The text is the editor's own while typing (fast typing must not wait for the document).
  const [val, setVal] = useState('');
  useEffect(() => { setVal(n?.text ?? ''); setTimeout(() => { ref.current?.focus(); ref.current?.select(); }, 0); }, [editing.value]);
  if (!n || !view) return null;
  const [x, y] = view.toScreen([n.x, n.y]);
  return (
    <textarea ref={ref} class="pl-textedit" style={{ left: `${x}px`, top: `${y}px`, width: `${n.w * view.k}px`, height: `${Math.max(n.h, 40) * view.k}px`, fontSize: `${14 * view.k}px` }} value={val}
      onInput={(e) => { const v = e.currentTarget.value; setVal(v); change<Diagram>((d) => { const m = d.nodes.find((q) => q.id === n.id); if (m) m.text = v; }, `txt-${n.id}`); }}
      onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); editing.value = null; } e.stopPropagation(); }} onBlur={() => (editing.value = null)} />
  );
}

export function DiagramEditor() {
  const d = diagram.value!;
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    const v = new DiagramView(ref.current!);
    view = v;
    const ro = new ResizeObserver(() => v.resize());
    ro.observe(ref.current!);
    v.resize();
    v.fit();
    const stop = effect(() => { void diagram.value; void sel.value; void picRev.value; v.draw(); });
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.startsWith('Arrow')) { grow(({ ArrowDown: 'bottom', ArrowUp: 'top', ArrowLeft: 'left', ArrowRight: 'right' } as Record<string, DSide>)[e.key]); e.preventDefault(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.value.length) { deleteSel(); e.preventDefault(); return; }
      if (e.key === 'Enter' && sel.value.length === 1 && diagram.value?.nodes.some((n) => n.id === sel.value[0])) { editing.value = sel.value[0]; e.preventDefault(); return; }
      if (e.key === 'Escape') { sel.value = []; e.preventDefault(); }
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey) { v.fit(); e.preventDefault(); }
    };
    addEventListener('keydown', key);
    (window as any).__diagramView = v;
    (window as any).__planSel = () => sel.value;
    return () => { stop(); ro.disconnect(); removeEventListener('keydown', key); view = null; };
  }, []);
  const set = (fn: (x: Diagram) => void) => change<Diagram>(fn);
  const selNode = sel.value.length === 1 ? d.nodes.find((n) => n.id === sel.value[0]) : null;
  const selEdge = sel.value.length === 1 ? d.edges.find((e) => e.id === sel.value[0]) : null;
  const doArrange = () => {
    const pos = arrange(d);
    change<Diagram>((x) => { for (const n of x.nodes) { const p = pos.get(n.id); if (p) { n.x = p[0]; n.y = p[1]; } } });
    setTimeout(() => view?.fit(), 30);
  };
  return (
    <div class="pl-editor">
      <div class="pl-toolbar">
        <Select value={d.type} options={[['flowchart', 'Flowchart'], ['org', 'Org chart'], ['mind', 'Mind map'], ['free', 'Free diagram']]} onChange={(v) => set((x) => { x.type = v; x.direction = v === 'mind' ? 'right' : x.direction; })} />
        <Select value={d.direction} options={[['down', 'Top to bottom'], ['right', 'Left to right']]} onChange={(v) => set((x) => void (x.direction = v))} />
        <Select value={d.theme} options={Object.keys(THEMES).map((t) => [t, t] as [string, string])} onChange={(v) => set((x) => void (x.theme = v))} />
        <button class="small" onClick={doArrange} title="Arrange: org charts and mind maps as trees, flowcharts in layers">⚟ Arrange</button>
        <button class="small" onClick={() => view?.fit()} title="Fit (F)">⤢ Fit</button>
        <span class="grow" />
        <div class="pl-menu">
          <button class="small" onClick={() => setMenu(!menu)}>Export ▾</button>
          {menu && <div class="pl-drop" onClick={() => setMenu(false)}>
            <button onClick={() => void exportDiagram(d, 'pdf', pictureOf)}>PDF</button>
            <button onClick={() => void exportDiagram(d, 'svg', pictureOf)}>SVG</button>
            <button onClick={() => void exportDiagram(d, 'png', pictureOf)}>PNG</button>
          </div>}
        </div>
      </div>
      <div class="pl-main">
        <div class="pl-side">
          <div class="pl-sidebody">
            {LIBRARY.map(([group, shapes]) => (
              <div key={group}>
                <div class="pl-group">{group}</div>
                <div class="pl-shapes">{shapes.map(([s, l]) => <button key={s} class="pl-shape" title={l} onClick={() => addNode(s)}><ShapeIcon shape={s} /><span>{l}</span></button>)}</div>
              </div>
            ))}
            <p class="small muted">Drag from a blue dot on a shape to another shape to join them. Ctrl + arrow keys add a joined shape on that side; Enter edits the text.</p>
          </div>
        </div>
        <div class="pl-centre">
          <div class="pl-view" ref={ref} />
          <TextEditor d={d} />
          <div class="pl-status">{d.nodes.filter((n) => n.shape !== 'lane' && n.shape !== 'container').length} shapes · {d.edges.length} connectors<span class="grow" /><span class="muted">Right-drag pans, wheel zooms, Alt while dragging: no snapping</span></div>
        </div>
        <div class="pl-props">
          {selNode ? <NodeProps n={selNode} d={d} /> : selEdge ? <EdgeProps e={selEdge} /> : sel.value.length > 1 ? (
            <><h4>{sel.value.length} selected</h4><button class="small danger" onClick={deleteSel}>Delete</button></>
          ) : (
            <>
              <h4>Diagram</h4>
              <p class="small muted">Add shapes from the library on the left. Arrange lays the diagram out by its kind.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A small picture of a shape for the library. */
function ShapeIcon(p: { shape: DShape }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, g = c.getContext('2d')!;
    const dpr = devicePixelRatio || 1;
    c.width = 34 * dpr;
    c.height = 24 * dpr;
    g.scale(dpr, dpr);
    const n: DNode = { id: 'i', shape: p.shape, x: 3, y: 3, w: 28, h: p.shape === 'circle' ? 18 : 18, text: '' };
    if (p.shape === 'circle') { n.x = 8; n.w = 18; }
    if (p.shape === 'person') { n.x = 9; n.w = 16; }
    const d: Diagram = { id: 'i', kind: 'diagram', name: '', type: 'free', direction: 'down', theme: 'Night', nodes: [n], edges: [] };
    drawDiagram(g, d, { ...screenLook(4) });
  }, [p.shape]);
  return <canvas ref={ref} style={{ width: '34px', height: '24px' }} />;
}
