// Video scopes drawn from a small copy of the frame (code values, top row first): waveform,
// RGB parade, vectorscope and histogram, with their scales.

export type ScopeKind = 'waveform' | 'parade' | 'vectorscope' | 'histogram';

const Y = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function tone(acc: Float32Array, max: number): (i: number) => number {
  const k = 1 / Math.log1p(Math.max(1, max));
  return (i) => Math.min(1, Math.log1p(acc[i]) * k);
}

/** Draws a scope of `px` (w × h RGBA) into a canvas the size it has on the page. */
export function drawScope(cv: HTMLCanvasElement, kind: ScopeKind, px: Uint8Array, w: number, h: number, opts: { rgbWave?: boolean } = {}) {
  const W = cv.width, H = cv.height;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(W, H);
  const out = img.data;
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 10; out[i + 1] = 12; out[i + 2] = 16; out[i + 3] = 255;
  }
  const pad = 14;
  const ph = H - pad * 2;
  const put = (x: number, y: number, r: number, gg: number, b: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 4;
    out[o] = Math.min(255, out[o] + r);
    out[o + 1] = Math.min(255, out[o + 1] + gg);
    out[o + 2] = Math.min(255, out[o + 2] + b);
  };
  if (kind === 'waveform' || kind === 'parade') {
    const parts = kind === 'parade' ? 3 : 1;
    const pw = Math.floor((W - pad * 2) / parts);
    const accs = Array.from({ length: kind === 'parade' || opts.rgbWave ? 3 : 1 }, () => new Float32Array(W * H));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const r = px[o] / 255, gg = px[o + 1] / 255, b = px[o + 2] / 255;
        if (kind === 'parade') {
          [r, gg, b].forEach((v, c) => {
            const X = pad + c * pw + Math.floor((x / w) * (pw - 4));
            const Yy = pad + Math.round((1 - v) * ph);
            accs[c][Yy * W + X]++;
          });
        } else if (opts.rgbWave) {
          [r, gg, b].forEach((v, c) => {
            const X = pad + Math.floor((x / w) * (W - pad * 2));
            accs[c][(pad + Math.round((1 - v) * ph)) * W + X]++;
          });
        } else {
          const X = pad + Math.floor((x / w) * (W - pad * 2));
          accs[0][(pad + Math.round((1 - Y(r, gg, b)) * ph)) * W + X]++;
        }
      }
    }
    const max = (w * h) / (W - pad * 2) * 0.25;
    const colours = accs.length === 1 ? [[150, 255, 150]] : [[255, 70, 70], [70, 255, 70], [90, 120, 255]];
    accs.forEach((acc, c) => {
      const t = tone(acc, max);
      for (let i = 0; i < acc.length; i++) {
        if (!acc[i]) continue;
        const v = t(i);
        const o = i * 4;
        out[o] = Math.min(255, out[o] + colours[c][0] * v);
        out[o + 1] = Math.min(255, out[o + 1] + colours[c][1] * v);
        out[o + 2] = Math.min(255, out[o + 2] + colours[c][2] * v);
      }
    });
  } else if (kind === 'vectorscope') {
    const R = Math.min(W, H) / 2 - pad;
    const cx = W / 2, cy = H / 2;
    const acc = new Float32Array(W * H);
    for (let i = 0; i < w * h; i++) {
      const r = px[i * 4] / 255, gg = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255;
      const yy = Y(r, gg, b);
      // Cb and Cr (Rec. 709), ±0.5.
      const cb = (b - yy) / 1.8556, cr = (r - yy) / 1.5748;
      const X = Math.round(cx + cb * 2 * R), Yy = Math.round(cy - cr * 2 * R);
      if (X >= 0 && Yy >= 0 && X < W && Yy < H) acc[Yy * W + X]++;
    }
    const t = tone(acc, (w * h) / 400);
    for (let i = 0; i < acc.length; i++) if (acc[i]) {
      const v = t(i);
      out[i * 4] = Math.min(255, out[i * 4] + 120 * v);
      out[i * 4 + 1] = Math.min(255, out[i * 4 + 1] + 255 * v);
      out[i * 4 + 2] = Math.min(255, out[i * 4 + 2] + 140 * v);
    }
  } else {
    const bins = [new Float32Array(256), new Float32Array(256), new Float32Array(256)];
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) bins[c][px[i * 4 + c]]++;
    const max = Math.max(1, ...bins.flatMap((b) => Array.from(b.subarray(2, 254))));
    const colours = [[200, 50, 50], [50, 200, 50], [60, 90, 230]];
    for (let x = 0; x < W - pad * 2; x++) {
      const bin = Math.floor((x / (W - pad * 2)) * 255);
      for (let c = 0; c < 3; c++) {
        const hgt = Math.min(1, bins[c][bin] / max) * ph;
        for (let y = 0; y < hgt; y++) put(pad + x, pad + ph - y, colours[c][0] * 0.6, colours[c][1] * 0.6, colours[c][2] * 0.6);
      }
    }
  }
  g.putImageData(img, 0, 0);
  // Scales.
  g.strokeStyle = '#30363d';
  g.fillStyle = '#6e7681';
  g.font = '9px JetBrains Mono, monospace';
  g.lineWidth = 1;
  if (kind === 'vectorscope') {
    const R = Math.min(W, H) / 2 - pad;
    const cx = W / 2, cy = H / 2;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.moveTo(cx - R, cy);
    g.lineTo(cx + R, cy);
    g.moveTo(cx, cy - R);
    g.lineTo(cx, cy + R);
    g.stroke();
    // 75 % targets and the skin tone line.
    const targets: [string, number, number, number][] = [['R', 0.75, 0, 0], ['Yl', 0.75, 0.75, 0], ['G', 0, 0.75, 0], ['Cy', 0, 0.75, 0.75], ['B', 0, 0, 0.75], ['Mg', 0.75, 0, 0.75]];
    for (const [n, r, gg, b] of targets) {
      const yy = Y(r, gg, b);
      const X = cx + ((b - yy) / 1.8556) * 2 * R, Yy = cy - ((r - yy) / 1.5748) * 2 * R;
      g.strokeRect(X - 4, Yy - 4, 8, 8);
      g.fillText(n, X + 6, Yy + 3);
    }
    g.strokeStyle = '#d2992299';
    g.beginPath();
    g.moveTo(cx, cy);
    const skin = (123 * Math.PI) / 180;
    g.lineTo(cx + Math.cos(skin) * R, cy - Math.sin(skin) * R);
    g.stroke();
  } else {
    for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      const y = 14 + Math.round((1 - v) * (H - 28)) + 0.5;
      g.beginPath();
      g.moveTo(14, y);
      g.lineTo(W - 4, y);
      g.stroke();
      if (kind !== 'histogram') g.fillText(String(Math.round(v * 1023)), 1, y - 2);
    }
  }
}
