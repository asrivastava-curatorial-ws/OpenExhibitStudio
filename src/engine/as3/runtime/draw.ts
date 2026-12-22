// Drawing the ActionScript display list on a canvas: each object in its parent's space with its
// alpha, colour transform, filters (in order, as Flash applies them), blend mode, mask and scroll
// rectangle; timeline mask layers mask the layers under them.

import type { Animation } from '../../../shared/model';
import { applyColor, filterSupported, scratch, type RenderEnv } from '../../anim/render';

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DrawState {
  env: RenderEnv;
  anim: Animation;
  /** Nesting level (scratch canvases are per level). */
  depth: number;
  /** Canvas transform of the stage's origin (masks are placed from it). */
  stageTf: DOMMatrix;
  /** Stage pixels → canvas pixels. */
  scale: number;
  /** Seconds (text carets blink). */
  now: number;
  focus: any;
  /** Undoes the camera for objects on layers attached to it. */
  camInv?: number[];
}

const BLENDS: Record<string, GlobalCompositeOperation> = {
  normal: 'source-over', layer: 'source-over', multiply: 'multiply', screen: 'screen', lighten: 'lighten', darken: 'darken',
  difference: 'difference', add: 'lighter', overlay: 'overlay', hardlight: 'hard-light', invert: 'difference', alpha: 'destination-in',
  erase: 'destination-out', subtract: 'difference', shader: 'source-over',
};

const SLOT = 300;
const PER_DEPTH = 6;

function slot(depth: number, k: number): number {
  return SLOT + Math.min(depth, 60) * PER_DEPTH + k;
}

function fresh(c: HTMLCanvasElement | OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const x = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalCompositeOperation = 'source-over';
  x.globalAlpha = 1;
  (x as any).filter = 'none';
  x.shadowColor = 'transparent';
  x.shadowBlur = 0;
  x.shadowOffsetX = 0;
  x.shadowOffsetY = 0;
  x.clearRect(0, 0, c.width, c.height);
  return x;
}

const rgba = (color: number, a: number) => `rgba(${(color >> 16) & 255},${(color >> 8) & 255},${color & 255},${Math.max(0, Math.min(1, a))})`;

function hasColor(ct: any): boolean {
  return ct.redMultiplier !== 1 || ct.greenMultiplier !== 1 || ct.blueMultiplier !== 1 || ct.redOffset || ct.greenOffset || ct.blueOffset || ct.alphaOffset;
}

/** Draws one display object (and what it holds) in its parent's coordinates. */
export function drawObject(g: G, o: any, st: DrawState) {
  if (!o._visible || o._maskOf) return;
  const ct = o._ct;
  const alpha = Math.max(0, Math.min(1, ct.alphaMultiplier + ct.alphaOffset / 255));
  if (alpha <= 0) return;
  const m = o._m;
  const filters: any[] = o._filters ?? [];
  const blend: string = o._blend ?? 'normal';
  const mask = o._mask, sr = o._scrollRect;
  const color = hasColor(ct);
  if (!color && !filters.length && (blend === 'normal' || blend === 'layer') && !mask && !sr) {
    g.save();
    g.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    g.globalAlpha *= alpha;
    o._draw(g, st);
    g.restore();
    return;
  }
  const W = g.canvas.width, H = g.canvas.height;
  const inner: DrawState = { ...st, depth: st.depth + 1 };
  const off = scratch(slot(st.depth, 0), W, H);
  const oc = fresh(off);
  oc.setTransform(g.getTransform());
  oc.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  if (sr) {
    oc.beginPath();
    oc.rect(0, 0, sr.width, sr.height);
    oc.clip();
    oc.translate(-sr.x, -sr.y);
  }
  o._draw(oc, inner);
  if (mask) {
    const mc = fresh(scratch(slot(st.depth, 1), W, H));
    mc.setTransform(st.stageTf);
    const mm: number[] = mask._parent ? mask._toStageMatrix() : mulM(o._parent ? o._parent._toStageMatrix() : [1, 0, 0, 1, 0, 0], mask._m);
    mc.transform(mm[0], mm[1], mm[2], mm[3], mm[4], mm[5]);
    mask._draw(mc, inner);
    oc.setTransform(1, 0, 0, 1, 0, 0);
    oc.globalCompositeOperation = 'destination-in';
    oc.drawImage(mc.canvas as CanvasImageSource, 0, 0);
    oc.globalCompositeOperation = 'source-over';
  }
  if (color) applyColor(oc, [ct.redMultiplier, ct.greenMultiplier, ct.blueMultiplier, ct.redOffset, ct.greenOffset, ct.blueOffset], W, H);
  const result = filters.length ? applyFilters(off, filters, st, W, H) : off;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha *= alpha;
  g.globalCompositeOperation = BLENDS[blend] ?? 'source-over';
  g.drawImage(result as CanvasImageSource, 0, 0);
  g.restore();
}

function mulM(m: number[], n: number[]): number[] {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** Children of a container in order; timeline mask layers mask the layers they cover. */
export function drawChildren(g: G, kids: any[], st: DrawState) {
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k._clipMasker) continue;
    if (k._clipGroup) {
      const group = k._clipGroup;
      let j = i;
      while (j < kids.length && (kids[j]._clipGroup === group || kids[j]._clipMasker === group)) j++;
      const masked = kids.slice(i, j).filter((c) => c._clipGroup === group);
      const maskers = kids.filter((c) => c._clipMasker === group);
      drawMasked(g, masked, maskers, st);
      i = j - 1;
      continue;
    }
    if (k._camFixed && st.camInv) {
      const m = st.camInv;
      g.save();
      g.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawObject(g, k, st);
      g.restore();
    } else drawObject(g, k, st);
  }
}

function drawMasked(g: G, masked: any[], maskers: any[], st: DrawState) {
  if (!maskers.length) return;
  const W = g.canvas.width, H = g.canvas.height;
  const inner: DrawState = { ...st, depth: st.depth + 1 };
  const cc = fresh(scratch(slot(st.depth, 2), W, H));
  const mc = fresh(scratch(slot(st.depth, 3), W, H));
  cc.setTransform(g.getTransform());
  mc.setTransform(g.getTransform());
  for (const k of masked) drawObject(cc, k, inner);
  for (const k of maskers) {
    if (!k._visible) continue;
    const m = k._m;
    mc.save();
    mc.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    k._draw(mc, inner);
    mc.restore();
  }
  cc.setTransform(1, 0, 0, 1, 0, 0);
  cc.globalCompositeOperation = 'destination-in';
  cc.drawImage(mc.canvas as CanvasImageSource, 0, 0);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(cc.canvas as CanvasImageSource, 0, 0);
  g.restore();
}

// ---------------------------------------------------------------- filters

/** Filters one after another (each works on what the one before made); returns the canvas holding the result. */
function applyFilters(src: HTMLCanvasElement | OffscreenCanvas, filters: any[], st: DrawState, W: number, H: number) {
  let cur = src;
  let n = 0;
  const next = () => fresh(scratch(slot(st.depth, 4 + (n++ % 2)), W, H));
  for (const f of filters) {
    const kind = f?._kind as string | undefined;
    if (!kind) continue;
    const s = st.scale;
    if (kind === 'colorMatrix') {
      colorMatrix(cur, f.matrix);
      continue;
    }
    if (kind === 'blur') {
      const b = ((Number(f.blurX) + Number(f.blurY)) / 2) * s;
      if (b <= 0 || !filterSupported) continue;
      const out = next();
      (out as any).filter = `blur(${b / 2}px)`;
      out.drawImage(cur as CanvasImageSource, 0, 0);
      (out as any).filter = 'none';
      cur = out.canvas as OffscreenCanvas;
      continue;
    }
    if (kind === 'shadow' || kind === 'glow' || kind === 'bevel') {
      const out = next();
      const blur = ((Number(f.blurX) + Number(f.blurY)) / 2) * s;
      const strength = Math.max(0, Math.min(6, Number(f.strength ?? 1)));
      const passes = Math.max(1, Math.round(strength * (kind === 'glow' ? 1.5 : 1)));
      const shadows: { color: string; dx: number; dy: number; inner: boolean }[] = [];
      if (kind === 'bevel') {
        const a = (Number(f.angle) * Math.PI) / 180, d = Number(f.distance) * s;
        const type = String(f.type ?? 'inner');
        const inner = type !== 'outer';
        shadows.push({ color: rgba(f.highlightColor, f.highlightAlpha), dx: -Math.cos(a) * d, dy: -Math.sin(a) * d, inner });
        shadows.push({ color: rgba(f.shadowColor, f.shadowAlpha), dx: Math.cos(a) * d, dy: Math.sin(a) * d, inner });
      } else {
        const a = kind === 'shadow' ? (Number(f.angle) * Math.PI) / 180 : 0, d = kind === 'shadow' ? Number(f.distance) * s : 0;
        shadows.push({ color: rgba(Number(f.color) >>> 0, Number(f.alpha)), dx: Math.cos(a) * d, dy: Math.sin(a) * d, inner: !!f.inner });
      }
      const knockout = !!f.knockout, hide = !!f.hideObject;
      const outerOnes = shadows.filter((x) => !x.inner), innerOnes = shadows.filter((x) => x.inner);
      // Outer shadows and glows under the object.
      const FAR = W + 4 * Math.max(16, blur);
      for (const sh of outerOnes) {
        out.shadowColor = sh.color;
        out.shadowBlur = blur;
        out.shadowOffsetX = sh.dx + FAR;
        out.shadowOffsetY = sh.dy;
        for (let i = 0; i < passes; i++) out.drawImage(cur as CanvasImageSource, -FAR, 0);
      }
      out.shadowColor = 'transparent';
      out.shadowBlur = 0;
      out.shadowOffsetX = 0;
      out.shadowOffsetY = 0;
      if (outerOnes.length && knockout) {
        out.globalCompositeOperation = 'destination-out';
        out.drawImage(cur as CanvasImageSource, 0, 0);
        out.globalCompositeOperation = 'source-over';
      } else if (!hide && !knockout) out.drawImage(cur as CanvasImageSource, 0, 0);
      // Inner shadows and glows: the shadow of everything outside, kept where the object is.
      if (innerOnes.length) {
        const inv = fresh(scratch(2000 + Math.min(st.depth, 60) * 2, W, H));
        inv.fillStyle = '#000';
        inv.fillRect(0, 0, W, H);
        inv.globalCompositeOperation = 'destination-out';
        inv.drawImage(cur as CanvasImageSource, 0, 0);
        const layer = fresh(scratch(2001 + Math.min(st.depth, 60) * 2, W, H));
        layer.drawImage(cur as CanvasImageSource, 0, 0);
        layer.globalCompositeOperation = 'source-atop';
        if (knockout) layer.clearRect(0, 0, W, H);
        for (const sh of innerOnes) {
          layer.shadowColor = sh.color;
          layer.shadowBlur = blur;
          layer.shadowOffsetX = sh.dx + FAR;
          layer.shadowOffsetY = sh.dy;
          for (let i = 0; i < passes; i++) layer.drawImage(inv.canvas as CanvasImageSource, -FAR, 0);
        }
        layer.shadowColor = 'transparent';
        if (knockout) {
          out.clearRect(0, 0, W, H);
          out.globalCompositeOperation = 'source-over';
          // Keep only the inner shadow inside the shape.
          layer.globalCompositeOperation = 'destination-in';
          layer.shadowOffsetX = 0;
          layer.drawImage(cur as CanvasImageSource, 0, 0);
        }
        out.drawImage(layer.canvas as CanvasImageSource, 0, 0);
      }
      cur = out.canvas as OffscreenCanvas;
    }
  }
  return cur;
}

/** ColorMatrixFilter: each pixel through a 4×5 matrix (offsets in 0–255). */
function colorMatrix(c: HTMLCanvasElement | OffscreenCanvas, m: number[]) {
  if (!Array.isArray(m) || m.length < 20) return;
  const x = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
  const img = x.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (!a) continue;
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    d[i] = m[0] * r + m[1] * gg + m[2] * b + m[3] * a + m[4];
    d[i + 1] = m[5] * r + m[6] * gg + m[7] * b + m[8] * a + m[9];
    d[i + 2] = m[10] * r + m[11] * gg + m[12] * b + m[13] * a + m[14];
    d[i + 3] = m[15] * r + m[16] * gg + m[17] * b + m[18] * a + m[19];
  }
  x.putImageData(img, 0, 0);
}
