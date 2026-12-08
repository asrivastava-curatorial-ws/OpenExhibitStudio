// Test patterns. Content patterns are drawn across a whole screen (so overlapping projectors show
// the same lines — the way to align them); raster patterns identify one output's own pixels.

import * as THREE from 'three';
import type { Output, Pattern } from '../shared/model';
import { alignmentLayout, drawMarker, ALIGN_MARKER } from './markers';

function texture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  return t;
}

/** A pattern covering a screen of w × h pixels (drawn at most 4096 wide). */
export function contentPattern(type: Pattern, w: number, h: number): THREE.CanvasTexture {
  const s = Math.min(1, 4096 / w, 4096 / h);
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(w * s));
  c.height = Math.max(2, Math.round(h * s));
  const g = c.getContext('2d')!;
  const W = c.width, H = c.height;
  switch (type) {
    case 'white': g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); break;
    case 'black': g.fillStyle = '#000'; g.fillRect(0, 0, W, H); break;
    case 'bars': {
      const cols = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
      cols.forEach((col, i) => { g.fillStyle = col; g.fillRect((i * W) / 7, 0, W / 7 + 1, H * 0.7); });
      for (let i = 0; i < 16; i++) { const v = Math.round((i / 15) * 255); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect((i * W) / 16, H * 0.7, W / 16 + 1, H * 0.3); }
      break;
    }
    case 'gradient': {
      const gr = g.createLinearGradient(0, 0, W, 0);
      gr.addColorStop(0, '#000');
      gr.addColorStop(1, '#fff');
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H / 2);
      g.fillStyle = '#808080';
      g.fillRect(0, H / 2, W, H / 2);
      break;
    }
    case 'checker': {
      const n = 32;
      const cs = W / n;
      for (let y = 0; y * cs < H; y++) for (let x = 0; x < n; x++) { g.fillStyle = (x + y) % 2 ? '#fff' : '#000'; g.fillRect(x * cs, y * cs, cs + 1, cs + 1); }
      break;
    }
    default: {
      // Alignment grid: fine lines every 1/32 of the width, strong every 1/8, labels and circles.
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const step = W / 32;
      for (let i = 0; i * step <= H + step; i++) line(g, 0, i * step, W, i * step, i % 4 === 0 ? '#ffffff' : '#555555', i % 4 === 0 ? 2 : 1);
      for (let i = 0; i <= 32; i++) line(g, i * step, 0, i * step, H, i % 4 === 0 ? '#ffffff' : '#555555', i % 4 === 0 ? 2 : 1);
      g.strokeStyle = '#58a6ff';
      g.lineWidth = 2;
      for (let i = 0; i < 32; i += 4) {
        g.beginPath();
        g.arc(i * step + 2 * step, H / 2, 1.8 * step, 0, Math.PI * 2);
        g.stroke();
      }
      g.fillStyle = '#d29922';
      g.font = `${Math.round(step * 0.5)}px 'JetBrains Mono', monospace`;
      for (let x = 0; x < 32; x += 4) for (let y = 0; y * step < H; y += 4) g.fillText(`${x / 4},${y / 4}`, x * step + 6, y * step + step * 0.6);
      line(g, W / 2, 0, W / 2, H, '#f85149', 3);
      line(g, 0, H / 2, W, H / 2, '#f85149', 3);
    }
  }
  return texture(c);
}

function line(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, width: number) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

/** A pattern on one output's own raster: its name, edges, corners and centre. */
export function rasterPattern(type: Pattern, o: Output): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  const s = Math.min(1, 2048 / o.resolution[0]);
  c.width = Math.round(o.resolution[0] * s);
  c.height = Math.round(o.resolution[1] * s);
  const g = c.getContext('2d')!;
  const W = c.width, H = c.height;
  if (type === 'white' || type === 'black') {
    g.fillStyle = type === 'white' ? '#fff' : '#000';
    g.fillRect(0, 0, W, H);
    return texture(c);
  }
  if (type === 'markers') {
    // Camera alignment: markers at known places of the raster, on black.
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    for (const m of alignmentLayout()) drawMarker(g, m.id, m.x * W, m.y * H, ALIGN_MARKER * H);
    return texture(c);
  }
  g.fillStyle = '#0d1117';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = '#3fb950';
  g.lineWidth = 6;
  g.strokeRect(3, 3, W - 6, H - 6);
  line(g, 0, 0, W, H, '#30363d', 2);
  line(g, W, 0, 0, H, '#30363d', 2);
  line(g, W / 2, 0, W / 2, H, '#f85149', 2);
  line(g, 0, H / 2, W, H / 2, '#f85149', 2);
  g.fillStyle = '#e6edf3';
  g.textAlign = 'center';
  g.font = `700 ${Math.round(H * 0.11)}px 'Noto Sans', sans-serif`;
  g.fillText(o.name, W / 2, H / 2 - H * 0.06);
  g.font = `${Math.round(H * 0.045)}px 'JetBrains Mono', monospace`;
  g.fillStyle = '#8b949e';
  g.fillText(`${o.resolution[0]} × ${o.resolution[1]} · ${o.id}`, W / 2, H / 2 + H * 0.08);
  g.font = `${Math.round(H * 0.04)}px 'JetBrains Mono', monospace`;
  g.fillStyle = '#d29922';
  g.textAlign = 'left';
  g.fillText('↖ top left', 18, H * 0.07);
  g.textAlign = 'right';
  g.fillText('top right ↗', W - 18, H * 0.07);
  g.fillText('bottom right ↘', W - 18, H - 24);
  g.textAlign = 'left';
  g.fillText('↙ bottom left', 18, H - 24);
  return texture(c);
}
