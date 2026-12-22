// 'simulatorium/schematic.js' for simulation packs: drawing in a fixed design size, and the parts of flow
// diagrams (pipes with moving flow, vessels, pumps, valves, turbines, coils, arrows, captions, glows).
// Written from the published pack API; no code of the Simulatorium app is used.

type Ctx = CanvasRenderingContext2D;
type Fit = { s: number; ox: number; oy: number };

/** Fonts and colours used when a call gives none (the runtime sets them from the theme). */
export const look = { font: '"Noto Sans", system-ui, sans-serif', mono: '"JetBrains Mono", monospace', ink: '#e6edf3', muted: '#8b949e', line: '#30363d', card: '#161b22', warn: '#d29922', bad: '#f85149', accent: '#58a6ff' };

/** How a design `width` × `height` fits the view (CSS pixels), centred, with `pad` around it. */
export function fit(view: { width: number; height: number }, width: number, height: number, pad = 0): Fit {
  const W = Math.max(1, view.width - 2 * pad), H = Math.max(1, view.height - 2 * pad);
  const s = Math.max(1e-6, Math.min(W / width, H / height));
  return { s, ox: (view.width - width * s) / 2, oy: (view.height - height * s) / 2 };
}

/**
 * Draws in a fixed design size, scaled and centred on the stage: use(view, 1000, 600, (fit) => { … }).
 * A pointer at CSS (px, py) is at design ((px − ox) / s, (py − oy) / s).
 */
export function use(view: { ctx: Ctx; width: number; height: number }, width: number, height: number, draw: (fit: Fit) => void, pad = 0): Fit {
  const f = fit(view, width, height, pad);
  const ctx = view.ctx;
  ctx.save();
  ctx.translate(f.ox, f.oy);
  ctx.scale(f.s, f.s);
  try {
    draw(f);
  } finally {
    ctx.restore();
  }
  return f;
}

export function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r = 6) {
  const k = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

export function text(ctx: Ctx, str: string, x: number, y: number, o: { color?: string; size?: number; font?: string; align?: CanvasTextAlign; baseline?: CanvasTextBaseline; weight?: string | number; bg?: string; maxWidth?: number } = {}) {
  const size = o.size ?? 14;
  ctx.save();
  ctx.font = `${o.weight ?? 400} ${size}px ${o.font ?? look.font}`;
  ctx.textAlign = o.align ?? 'left';
  ctx.textBaseline = o.baseline ?? 'middle';
  if (o.bg) {
    const w = Math.min(ctx.measureText(str).width, o.maxWidth ?? Infinity);
    const left = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
    const top = ctx.textBaseline === 'top' ? y : ctx.textBaseline === 'bottom' || ctx.textBaseline === 'alphabetic' ? y - size : y - size / 2;
    ctx.fillStyle = o.bg;
    roundRect(ctx, left - size * 0.35, top - size * 0.2, w + size * 0.7, size * 1.4, size * 0.3);
    ctx.fill();
  }
  ctx.fillStyle = o.color ?? look.ink;
  if (o.maxWidth) ctx.fillText(str, x, y, o.maxWidth);
  else ctx.fillText(str, x, y);
  ctx.restore();
}

/** A caption with a value, as on a mimic diagram. */
export function tag(ctx: Ctx, theme: any, x: number, y: number, caption: string, value: string, o: { align?: 'left' | 'center' | 'right'; state?: '' | 'warn' | 'bad'; scale?: number } = {}) {
  const k = o.scale ?? 1;
  const th = theme ?? {};
  const capSize = 11 * k, valSize = 15 * k, pad = 6 * k;
  ctx.save();
  ctx.font = `400 ${capSize}px ${th.fontBody ?? look.font}`;
  const cw = ctx.measureText(caption).width;
  ctx.font = `600 ${valSize}px ${th.fontMono ?? look.mono}`;
  const vw = ctx.measureText(value).width;
  const w = Math.max(cw, vw) + pad * 2, h = capSize + valSize + pad * 2.2;
  const left = o.align === 'center' ? x - w / 2 : o.align === 'right' ? x - w : x;
  const stateColor = o.state === 'bad' ? th.bad ?? look.bad : o.state === 'warn' ? th.warn ?? look.warn : null;
  ctx.fillStyle = th.card ?? look.card;
  roundRect(ctx, left, y, w, h, 5 * k);
  ctx.fill();
  ctx.lineWidth = stateColor ? 2 * k : 1 * k;
  ctx.strokeStyle = stateColor ?? th.line ?? look.line;
  ctx.stroke();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = th.muted ?? look.muted;
  ctx.font = `400 ${capSize}px ${th.fontBody ?? look.font}`;
  ctx.fillText(caption, left + pad, y + pad * 0.8);
  ctx.fillStyle = stateColor ?? th.ink ?? look.ink;
  ctx.font = `600 ${valSize}px ${th.fontMono ?? look.mono}`;
  ctx.fillText(value, left + pad, y + pad * 1.2 + capSize);
  ctx.restore();
  return { w, h };
}

function pathThrough(ctx: Ctx, pts: [number, number][], radius: number) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) ctx.arcTo(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], radius);
  ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
}

/** A pipe through [[x, y], …]; flow (−1…1) moves marks along it, phase is a running time in seconds. */
export function pipe(ctx: Ctx, pts: [number, number][], o: { color?: string; width?: number; casing?: string; radius?: number; flow?: number; phase?: number; marks?: string } = {}) {
  if (!pts || pts.length < 2) return;
  const width = o.width ?? 8;
  const radius = o.radius ?? width * 1.5;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  pathThrough(ctx, pts, radius);
  ctx.strokeStyle = o.casing ?? look.line;
  ctx.lineWidth = width + 4;
  ctx.stroke();
  ctx.strokeStyle = o.color ?? look.accent;
  ctx.lineWidth = width;
  ctx.stroke();
  const flow = Math.max(-1, Math.min(1, o.flow ?? 0));
  if (flow) {
    const dash = width * 1.2, gap = width * 2.4;
    ctx.setLineDash(o.marks === 'dots' ? [0.1, gap] : [dash, gap]);
    ctx.lineDashOffset = -(o.phase ?? 0) * flow * width * 9;
    ctx.strokeStyle = o.marks && o.marks.startsWith('#') ? o.marks : '#ffffffaa';
    ctx.lineWidth = Math.max(1.5, width * 0.4);
    if (o.marks === 'dots') ctx.lineWidth = width * 0.55;
    pathThrough(ctx, pts, radius);
    ctx.stroke();
  }
  ctx.restore();
}

/** A rounded tank; level 0…1 fills it from the bottom with `liquid`. */
export function vessel(ctx: Ctx, x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; radius?: number; level?: number; liquid?: string; lineWidth?: number } = {}) {
  const r = o.radius ?? Math.min(w, h) * 0.18;
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = o.fill ?? look.card;
  ctx.fill();
  const level = Math.max(0, Math.min(1, o.level ?? 0));
  if (level > 0) {
    ctx.save();
    roundRect(ctx, x, y, w, h, r);
    ctx.clip();
    ctx.fillStyle = o.liquid ?? '#1f6feb';
    ctx.fillRect(x, y + h * (1 - level), w, h * level + 1);
    ctx.restore();
  }
  roundRect(ctx, x, y, w, h, r);
  ctx.lineWidth = o.lineWidth ?? 2;
  ctx.strokeStyle = o.stroke ?? look.muted;
  ctx.stroke();
  ctx.restore();
}

/** A centrifugal pump: a circle with an outlet and an impeller that turns with `phase` when `on`. */
export function pump(ctx: Ctx, x: number, y: number, r: number, o: { fill?: string; stroke?: string; color?: string; on?: boolean; phase?: number; lineWidth?: number } = {}) {
  ctx.save();
  ctx.lineWidth = o.lineWidth ?? 2;
  ctx.strokeStyle = o.stroke ?? look.muted;
  ctx.fillStyle = o.fill ?? look.card;
  ctx.beginPath();
  ctx.rect(x, y - r, r * 1.25, r * 0.55);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.translate(x, y);
  ctx.rotate(o.on === false ? 0 : (o.phase ?? 0) * 6);
  ctx.strokeStyle = o.on === false ? o.stroke ?? look.muted : o.color ?? look.accent;
  ctx.lineWidth = Math.max(1.5, r * 0.12);
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(r * 0.45, -r * 0.1, r * 0.72, r * 0.12);
    ctx.stroke();
  }
  ctx.restore();
}

/** A valve (two triangles point to point); open 0…1 fills it. */
export function valve(ctx: Ctx, x: number, y: number, size: number, o: { open?: number; fill?: string; stroke?: string; color?: string; angle?: number; lineWidth?: number } = {}) {
  const s = size / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(o.angle ?? 0);
  ctx.beginPath();
  ctx.moveTo(-s, -s * 0.7);
  ctx.lineTo(s, s * 0.7);
  ctx.lineTo(s, -s * 0.7);
  ctx.lineTo(-s, s * 0.7);
  ctx.closePath();
  const open = Math.max(0, Math.min(1, o.open ?? 1));
  ctx.fillStyle = open > 0 ? o.color ?? look.accent : o.fill ?? look.card;
  ctx.globalAlpha = 0.25 + 0.75 * open;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineWidth = o.lineWidth ?? 2;
  ctx.strokeStyle = o.stroke ?? look.muted;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -s * 1.1);
  ctx.moveTo(-s * 0.45, -s * 1.1);
  ctx.lineTo(s * 0.45, -s * 1.1);
  ctx.stroke();
  ctx.restore();
}

/** A turbine: narrow at the steam inlet (left), wide at the exhaust; blades turn with `phase`. */
export function turbine(ctx: Ctx, x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; color?: string; phase?: number; lineWidth?: number } = {}) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y + h * 0.3);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h * 0.7);
  ctx.closePath();
  ctx.fillStyle = o.fill ?? look.card;
  ctx.fill();
  ctx.lineWidth = o.lineWidth ?? 2;
  ctx.strokeStyle = o.stroke ?? look.muted;
  ctx.stroke();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = o.color ?? look.accent;
  ctx.lineWidth = Math.max(1, w * 0.02);
  const n = 7, shift = ((o.phase ?? 0) * 3) % 1;
  for (let i = 0; i < n; i++) {
    const t = (i + shift) / n;
    const bx = x + w * (0.08 + 0.86 * t);
    const half = (h * (0.2 + 0.3 * t));
    ctx.beginPath();
    ctx.moveTo(bx, y + h / 2 - half);
    ctx.lineTo(bx + w * 0.03, y + h / 2 + half);
    ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(x - w * 0.08, y + h / 2);
  ctx.lineTo(x + w * 1.08, y + h / 2);
  ctx.strokeStyle = o.stroke ?? look.muted;
  ctx.lineWidth = Math.max(2, h * 0.05);
  ctx.stroke();
  ctx.restore();
}

/** A coil (heat-exchanger tubes) across a box. */
export function coil(ctx: Ctx, x: number, y: number, w: number, h: number, o: { turns?: number; color?: string; lineWidth?: number } = {}) {
  const n = Math.max(1, Math.round(o.turns ?? 6));
  ctx.save();
  ctx.strokeStyle = o.color ?? look.warn;
  ctx.lineWidth = o.lineWidth ?? 3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y + h / 2);
  const step = w / n;
  for (let i = 0; i < n; i++) {
    const x0 = x + i * step;
    ctx.bezierCurveTo(x0 + step * 0.25, y - h * 0.05, x0 + step * 0.75, y - h * 0.05, x0 + step * 0.5, y + h / 2);
    ctx.bezierCurveTo(x0 + step * 0.25, y + h * 1.05, x0 + step * 0.75, y + h * 1.05, x0 + step, y + h / 2);
  }
  ctx.stroke();
  ctx.restore();
}

export function arrow(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, o: { color?: string; width?: number; head?: number; dash?: number[] } = {}) {
  const w = o.width ?? 2, head = o.head ?? Math.max(8, w * 4);
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = o.color ?? look.ink;
  ctx.lineWidth = w;
  if (o.dash) ctx.setLineDash(o.dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2 - Math.cos(a) * head * 0.8, y2 - Math.sin(a) * head * 0.8);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a - 0.4), y2 - head * Math.sin(a - 0.4));
  ctx.lineTo(x2 - head * Math.cos(a + 0.4), y2 - head * Math.sin(a + 0.4));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function glow(ctx: Ctx, x: number, y: number, r: number, color: string, alpha = 0.6) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  const c = toRgb(color);
  g.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},${alpha})`);
  g.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`);
  ctx.save();
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function toRgb(c: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3,8})$/i.exec(c.trim());
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const r = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(c);
  return r ? [+r[1], +r[2], +r[3]] : [255, 255, 255];
}

const hex = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');

/** Blends two colours: mix('#000000', '#ffffff', 0.5) → '#808080'. */
export function mix(a: string, b: string, t: number): string {
  const p = toRgb(a), q = toRgb(b), k = Math.max(0, Math.min(1, t));
  return `#${hex(p[0] + (q[0] - p[0]) * k)}${hex(p[1] + (q[1] - p[1]) * k)}${hex(p[2] + (q[2] - p[2]) * k)}`;
}

const HEAT = ['#2f6fdf', '#22b8cf', '#3fb950', '#e3b341', '#f0883e', '#f85149'];

/** A colour from blue (lo) through to red (hi) for a temperature. */
export function tempColor(T: number, lo: number, hi: number, alpha?: number): string {
  const t = Math.max(0, Math.min(1, (T - lo) / (hi - lo || 1))) * (HEAT.length - 1);
  const i = Math.min(HEAT.length - 2, Math.floor(t));
  const c = mix(HEAT[i], HEAT[i + 1], t - i);
  if (alpha === undefined) return c;
  const rgb = toRgb(c);
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}
