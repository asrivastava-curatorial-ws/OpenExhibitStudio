// The live audience board, painted with the 2D canvas API so the same picture works full-screen in
// a browser and inside an exhibit scene (and therefore through projection mapping and blending).

import { drawText, fontCss, roundRect, wrap } from './text';
import qrcode from './qr';

export interface BoardTheme {
  bg: string;
  panel: string;
  fg: string;
  muted: string;
  accent: string;
  good: string;
  bad: string;
}

export const DARK: BoardTheme = { bg: '#0d1117', panel: '#161b22', fg: '#e6edf3', muted: '#8b949e', accent: '#58a6ff', good: '#3fb950', bad: '#f85149' };
export const LIGHT: BoardTheme = { bg: '#ffffff', panel: '#f6f8fa', fg: '#1f2328', muted: '#59636e', accent: '#0969da', good: '#1a7f37', bad: '#cf222e' };
export const TILE = ['#e5534b', '#3b82f6', '#d29922', '#3fb950', '#a371f7', '#ec6cb9', '#39c5cf', '#f0883e'];
const SHAPES = ['▲', '◆', '●', '■', '★', '⬟', '⬢', '✚'];

const images = new Map<string, HTMLImageElement | null>();
function img(url: string): HTMLImageElement | null {
  if (!url) return null;
  if (!images.has(url)) {
    images.set(url, null);
    const i = new Image();
    i.onload = () => images.set(url, i);
    i.src = url;
  }
  return images.get(url) ?? null;
}

function fitImage(ctx: CanvasRenderingContext2D, im: HTMLImageElement, x: number, y: number, w: number, h: number, cover = false) {
  const s = cover ? Math.max(w / im.naturalWidth, h / im.naturalHeight) : Math.min(w / im.naturalWidth, h / im.naturalHeight);
  const iw = im.naturalWidth * s, ih = im.naturalHeight * s;
  if (cover) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(im, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
    ctx.restore();
  } else ctx.drawImage(im, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}

function T(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, w: number, h: number, size: number, color: string, align = 'left', valign = 'top', weight = '600', font = 'Noto Sans') {
  drawText(ctx, s, x, y, w, h, { font, size, weight, color, align, valign, lineHeight: 1.2 });
}

/** Shrinks text until it fits the box. */
function fitText(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, w: number, h: number, max: number, color: string, align = 'center', valign = 'middle', weight = '700') {
  let size = max;
  while (size > 12) {
    ctx.font = fontCss({ font: 'Noto Sans', size, weight });
    const lines = wrap(ctx, s, w);
    if (lines.length * size * 1.2 <= h) break;
    size *= 0.9;
  }
  T(ctx, s, x, y, w, h, size, color, align, valign, weight);
}

function qr(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) {
  const m = qrcode(text);
  const n = m.length;
  const s = size / (n + 4);
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, x, y, size, size, size * 0.04);
  ctx.fill();
  ctx.fillStyle = '#000000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) ctx.fillRect(x + (c + 2) * s, y + (r + 2) * s, s + 0.4, s + 0.4);
}

export interface BoardOptions {
  view?: string;
  theme?: string;
  /** Show-clock milliseconds, for timers and animations. */
  now: number;
}

/** Paints the whole board for the session state `a` (the `aud` message). */
export function paintBoard(ctx: CanvasRenderingContext2D, w: number, h: number, a: any, o: BoardOptions) {
  const th = (o.theme ?? a?.theme) === 'light' ? LIGHT : DARK;
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, w, h);
  const u = Math.min(w / 1920, h / 1080);
  if (!a?.active) {
    T(ctx, 'No live session is running', 0, 0, w, h, 54 * u, th.muted, 'center', 'middle');
    return;
  }
  const view = o.view && o.view !== 'auto' ? o.view : a.phase === 'lobby' ? 'join' : a.phase === 'leaderboard' || a.phase === 'end' ? 'leaderboard' : 'slide';
  // Header: join code always visible (except on the join screen itself).
  const head = 96 * u;
  if (view !== 'join') {
    ctx.fillStyle = th.panel;
    ctx.fillRect(0, 0, w, head);
    const link = String(a.join || '').replace(/^https?:\/\//, '');
    T(ctx, `Join at ${link}`, 32 * u, 0, w * 0.6, head, 30 * u, th.muted, 'left', 'middle', '600', 'JetBrains Mono');
    T(ctx, `${a.count} 👤`, w * 0.6, 0, w * 0.4 - 140 * u, head, 30 * u, th.muted, 'right', 'middle', '600', 'JetBrains Mono');
    qr(ctx, a.join || ' ', w - 120 * u, 8 * u, 80 * u);
    if (a.total > 1 && view === 'slide') {
      ctx.fillStyle = th.accent;
      ctx.fillRect(0, head - 4 * u, (w * (a.index + 1)) / a.total, 4 * u);
    }
  }
  const box = { x: 60 * u, y: (view === 'join' ? 0 : head) + 40 * u, w: w - 120 * u, h: h - (view === 'join' ? 0 : head) - 80 * u };
  if (view === 'join') join(ctx, w, h, a, th, u);
  else if (view === 'leaderboard') leaderboard(ctx, box, a, th, u, o.now);
  else if (view === 'qa') qaBoard(ctx, box, a, th, u);
  else slide(ctx, box, a, th, u, o.now);
  reactions(ctx, w, h, a, u, o.now);
}

function join(ctx: CanvasRenderingContext2D, w: number, h: number, a: any, th: BoardTheme, u: number) {
  const size = Math.min(h * 0.62, w * 0.36);
  qr(ctx, a.join || ' ', w * 0.08, (h - size) / 2, size);
  const x = w * 0.08 + size + 80 * u, tw = w - x - 80 * u;
  fitText(ctx, a.title || 'Live session', x, h * 0.12, tw, 160 * u, 72 * u, th.fg, 'left', 'top');
  T(ctx, 'Scan the code or go to', x, h * 0.36, tw, 50 * u, 34 * u, th.muted, 'left', 'top', '400');
  T(ctx, String(a.join || '').replace(/^https?:\/\//, ''), x, h * 0.42, tw, 70 * u, 46 * u, th.accent, 'left', 'top', '700', 'JetBrains Mono');
  T(ctx, 'Code', x, h * 0.55, tw, 50 * u, 34 * u, th.muted, 'left', 'top', '400');
  T(ctx, String(a.code).replace(/(\d{3})(\d{3})/, '$1 $2'), x, h * 0.6, tw, 120 * u, 110 * u, th.fg, 'left', 'top', '800', 'JetBrains Mono');
  // Who has joined
  const people: any[] = a.people ?? [];
  T(ctx, `${a.count} joined${a.locked ? ' · joining closed' : ''}`, x, h * 0.78, tw, 44 * u, 30 * u, th.muted, 'left', 'top', '600');
  ctx.font = fontCss({ font: 'Noto Sans', size: 28 * u, weight: '600' });
  let px = x;
  const py = h * 0.84;
  for (const p of people.slice(0, 30)) {
    const label = `${p.avatar} ${p.name}`;
    const tw2 = ctx.measureText(label).width + 28 * u;
    if (px + tw2 > w - 40 * u) break;
    roundRect(ctx, px, py, tw2, 48 * u, 24 * u);
    ctx.fillStyle = th.panel;
    ctx.fill();
    ctx.fillStyle = th.fg;
    ctx.fillText(label, px + 14 * u, py + 33 * u);
    px += tw2 + 12 * u;
  }
}

function timer(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: any, th: BoardTheme, u: number, now: number) {
  const secs = a.slide?.seconds || 0;
  if (!secs || a.phase !== 'open') return;
  const left = a.paused != null ? a.paused / 1000 : Math.max(0, (a.deadline - now) / 1000);
  ctx.lineWidth = 10 * u;
  ctx.strokeStyle = th.panel;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = left < 5 ? th.bad : th.accent;
  ctx.beginPath();
  ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * left) / secs);
  ctx.stroke();
  T(ctx, a.paused != null ? '⏸' : String(Math.ceil(left)), x - r, y - r, 2 * r, 2 * r, r * 0.8, th.fg, 'center', 'middle', '700', 'JetBrains Mono');
}

function slide(ctx: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }, a: any, th: BoardTheme, u: number, now: number) {
  const s = a.slide;
  if (!s) return;
  const res = a.results ?? {};
  const reveal = a.phase === 'reveal' || a.phase === 'closed';
  if (s.type === 'content') return content(ctx, b, s, th, u);
  // Question text, timer at the right
  const titleH = 170 * u;
  timer(ctx, b.x + b.w - 70 * u, b.y + 70 * u, 60 * u, a, th, u, now);
  fitText(ctx, s.title || '', b.x, b.y, b.w - 170 * u, titleH, 64 * u, th.fg, 'left', 'middle');
  const area = { x: b.x, y: b.y + titleH + 20 * u, w: b.w, h: b.h - titleH - 20 * u };
  const answered = res.answered ?? 0;
  T(ctx, a.phase === 'open' ? `${answered} answered` : '', b.x, b.y + b.h - 10 * u, b.w, 40 * u, 26 * u, th.muted, 'right', 'bottom', '600');
  switch (s.type) {
    case 'choice': case 'multi': case 'poll': case 'image-choice':
      return options(ctx, area, s, res, th, u, a.phase === 'reveal' || (s.type === 'poll' && res.counts) || (s.live && res.counts), reveal, a);
    case 'wordcloud': case 'type':
      if (res.words) return cloud(ctx, area, res.words, th, u, s.type === 'type' && reveal ? res.correct : null);
      return waiting(ctx, area, s.type === 'type' ? 'Type your answer on your phone' : 'Send your words from your phone', th, u);
    case 'number':
      if (reveal && res.correct) {
        T(ctx, `Answer: ${res.correct.answer}${res.correct.tolerance ? ` ± ${res.correct.tolerance}` : ''}`, area.x, area.y, area.w, 90 * u, 64 * u, th.good, 'center', 'top', '700');
        if (res.average != null) T(ctx, `Average guess: ${Math.round(res.average * 100) / 100}`, area.x, area.y + 110 * u, area.w, 60 * u, 40 * u, th.muted, 'center', 'top', '400');
        return histogram(ctx, { ...area, y: area.y + 190 * u, h: area.h - 190 * u }, res.values ?? [], th, u);
      }
      return waiting(ctx, area, 'Enter a number on your phone', th, u);
    case 'scale': return scale(ctx, area, s, res, th, u);
    case 'ranking': return ranking(ctx, area, s, res, th, u);
    case 'ideas': return ideas(ctx, area, res.ideas ?? [], th, u);
    case 'qa': return qaBoard(ctx, area, a, th, u);
    case 'spinner': return spinner(ctx, area, s, a, th, u, now);
    case 'pin': return pin(ctx, area, s, res, th, u, reveal);
    case 'order': case 'match': case 'categorise':
      if (reveal && res.correct) return correctList(ctx, area, s, res, th, u);
      return waiting(ctx, area, s.type === 'order' ? 'Put the items in order on your phone' : s.type === 'match' ? 'Match the pairs on your phone' : 'Sort the items on your phone', th, u);
  }
}

function waiting(ctx: CanvasRenderingContext2D, b: any, msg: string, th: BoardTheme, u: number) {
  T(ctx, msg, b.x, b.y, b.w, b.h, 44 * u, th.muted, 'center', 'middle', '400');
}

function content(ctx: CanvasRenderingContext2D, b: any, s: any, th: BoardTheme, u: number) {
  const picture = img(s.image || '');
  if (s.layout === 'statement') return fitText(ctx, s.title || '', b.x, b.y, b.w, b.h, 110 * u, th.fg);
  if (s.layout === 'image' && picture) {
    fitImage(ctx, picture, b.x, b.y + 90 * u, b.w, b.h - 90 * u);
    return fitText(ctx, s.title || '', b.x, b.y, b.w, 80 * u, 56 * u, th.fg, 'center', 'top');
  }
  if (picture || s.layout === 'text-image') {
    fitText(ctx, s.title || '', b.x, b.y, b.w * 0.5, 160 * u, 64 * u, th.fg, 'left', 'top');
    bullets(ctx, s.body || '', b.x, b.y + 190 * u, b.w * 0.48, b.h - 190 * u, th, u);
    if (picture) fitImage(ctx, picture, b.x + b.w * 0.54, b.y, b.w * 0.46, b.h);
    return;
  }
  fitText(ctx, s.title || '', b.x, b.y + b.h * 0.15, b.w, b.h * 0.3, 96 * u, th.fg);
  if (s.body) bullets(ctx, s.body, b.x + b.w * 0.1, b.y + b.h * 0.5, b.w * 0.8, b.h * 0.5, th, u, 'center');
}

function bullets(ctx: CanvasRenderingContext2D, body: string, x: number, y: number, w: number, h: number, th: BoardTheme, u: number, align = 'left') {
  const lines = body.split('\n').map((l) => (l.startsWith('- ') ? '•  ' + l.slice(2) : l));
  drawText(ctx, lines.join('\n'), x, y, w, h, { font: 'Noto Sans', size: 40 * u, weight: '400', color: th.fg, align, valign: 'top', lineHeight: 1.45 });
}

function options(ctx: CanvasRenderingContext2D, b: any, s: any, res: any, th: BoardTheme, u: number, showCounts: boolean, reveal: boolean, a: any) {
  const opts: any[] = s.options ?? [];
  const counts: number[] = res.counts ?? opts.map(() => 0);
  const total = Math.max(1, counts.reduce((x: number, y: number) => x + y, 0));
  const correct: number[] = Array.isArray(res.correct) ? res.correct : [];
  const n = opts.length || 1;
  const imageMode = s.type === 'image-choice';
  // Bars when results are shown; coloured tiles while answering.
  if (showCounts && !imageMode) {
    const bw = Math.min(260 * u, (b.w - (n - 1) * 30 * u) / n);
    const gap = (b.w - bw * n) / Math.max(1, n - 1 + 2);
    const maxH = b.h - 140 * u;
    const max = Math.max(1, ...counts);
    opts.forEach((o, i) => {
      const x = b.x + gap + i * (bw + (n > 1 ? gap : 0));
      const hh = (counts[i] / max) * maxH;
      const right = correct.includes(i);
      ctx.globalAlpha = a.phase === 'reveal' && correct.length && !right ? 0.35 : 1;
      roundRect(ctx, x, b.y + maxH - hh + 50 * u, bw, Math.max(hh, 6 * u), 12 * u);
      ctx.fillStyle = TILE[i % TILE.length];
      ctx.fill();
      T(ctx, `${counts[i]}`, x, b.y + maxH - hh, bw, 46 * u, 36 * u, th.fg, 'center', 'bottom', '700');
      T(ctx, `${right && a.phase === 'reveal' ? '✓ ' : ''}${o.text}`, x - 20 * u, b.y + maxH + 60 * u, bw + 40 * u, 80 * u, 28 * u, right && a.phase === 'reveal' ? th.good : th.fg, 'center', 'top', '600');
      ctx.globalAlpha = 1;
    });
    void total;
    return;
  }
  const cols = imageMode ? Math.min(n, 4) : n > 4 ? 2 : n <= 2 ? n : 2;
  const rows = Math.ceil(n / cols);
  const gw = 24 * u;
  const tw = (b.w - gw * (cols - 1)) / cols, tht = Math.min(imageMode ? b.h : 170 * u, (b.h - gw * (rows - 1)) / rows);
  opts.forEach((o, i) => {
    const x = b.x + (i % cols) * (tw + gw), y = b.y + Math.floor(i / cols) * (tht + gw);
    const right = correct.includes(i);
    ctx.globalAlpha = reveal && a.phase === 'reveal' && correct.length && !right ? 0.35 : 1;
    roundRect(ctx, x, y, tw, tht, 16 * u);
    ctx.fillStyle = TILE[i % TILE.length];
    ctx.fill();
    if (imageMode) {
      const pic = img(o.image || '');
      if (pic) fitImage(ctx, pic, x + 8 * u, y + 8 * u, tw - 16 * u, tht - 70 * u, true);
      T(ctx, `${SHAPES[i % 8]} ${o.text}${showCounts ? ` — ${counts[i]}` : ''}`, x, y + tht - 62 * u, tw, 56 * u, 30 * u, '#fff', 'center', 'middle', '700');
    } else {
      T(ctx, SHAPES[i % 8], x + 24 * u, y, 60 * u, tht, 44 * u, '#ffffffcc', 'left', 'middle', '700');
      fitText(ctx, `${o.text}${right && a.phase === 'reveal' ? '  ✓' : ''}`, x + 90 * u, y + 10 * u, tw - 110 * u, tht - 20 * u, 44 * u, '#ffffff', 'left', 'middle', '700');
    }
    ctx.globalAlpha = 1;
  });
}

/** Word cloud: Archimedean spiral placement; bigger words for more votes. */
function cloud(ctx: CanvasRenderingContext2D, b: any, words: [string, number][], th: BoardTheme, u: number, highlight: string | null) {
  if (!words.length) return waiting(ctx, b, 'Send your words from your phone', th, u);
  const max = words[0][1];
  const placed: [number, number, number, number][] = [];
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  words.slice(0, 60).forEach(([word, n], i) => {
    const size = (24 + 76 * Math.sqrt(n / max)) * u;
    ctx.font = fontCss({ font: 'Noto Sans', size, weight: '700' });
    const ww = ctx.measureText(word).width, hh = size * 1.05;
    for (let t = 0; t < 2000; t += 1) {
      const ang = t * 0.35, rad = 4 * u * ang;
      const x = cx + Math.cos(ang) * rad * 1.6 - ww / 2, y = cy + Math.sin(ang) * rad - hh / 2;
      if (x < b.x || y < b.y || x + ww > b.x + b.w || y + hh > b.y + b.h) {
        if (rad > Math.max(b.w, b.h)) break;
        continue;
      }
      if (placed.some(([px, py, pw, ph]) => x < px + pw && x + ww > px && y < py + ph && y + hh > py)) continue;
      placed.push([x, y, ww, hh]);
      const hl = highlight && word.toLowerCase() === String(highlight).toLowerCase();
      ctx.fillStyle = hl ? th.good : TILE[i % TILE.length];
      ctx.fillText(word, x, y + size * 0.86);
      break;
    }
  });
}

function histogram(ctx: CanvasRenderingContext2D, b: any, values: number[], th: BoardTheme, u: number) {
  if (!values.length) return;
  const lo = Math.min(...values), hi = Math.max(...values);
  const bins = 12;
  const counts = new Array(bins).fill(0);
  for (const v of values) counts[Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo || 1)) * bins))]++;
  const max = Math.max(...counts);
  const bw = b.w / bins;
  counts.forEach((c, i) => {
    const hh = (c / max) * (b.h - 60 * u);
    ctx.fillStyle = th.accent;
    ctx.fillRect(b.x + i * bw + 4 * u, b.y + b.h - 40 * u - hh, bw - 8 * u, hh);
  });
  T(ctx, String(Math.round(lo * 100) / 100), b.x, b.y + b.h - 36 * u, 200 * u, 36 * u, 24 * u, th.muted, 'left', 'top', '400');
  T(ctx, String(Math.round(hi * 100) / 100), b.x + b.w - 200 * u, b.y + b.h - 36 * u, 200 * u, 36 * u, 24 * u, th.muted, 'right', 'top', '400');
}

function scale(ctx: CanvasRenderingContext2D, b: any, s: any, res: any, th: BoardTheme, u: number) {
  const st: string[] = s.statements?.length ? s.statements : [''];
  const max = s.max || 5;
  const rowH = Math.min(150 * u, b.h / st.length);
  st.forEach((name, i) => {
    const y = b.y + i * rowH;
    const avg = res.averages?.[i] ?? 0;
    T(ctx, name, b.x, y, b.w * 0.3, rowH, 34 * u, th.fg, 'left', 'middle', '600');
    const x0 = b.x + b.w * 0.32, w0 = b.w * 0.56;
    roundRect(ctx, x0, y + rowH / 2 - 14 * u, w0, 28 * u, 14 * u);
    ctx.fillStyle = th.panel;
    ctx.fill();
    const hist: number[] = res.hist?.[i] ?? [];
    const hm = Math.max(1, ...hist);
    hist.forEach((c, k) => {
      const hx = x0 + (k / Math.max(1, max - 1)) * w0;
      ctx.fillStyle = th.accent + '55';
      const hh = (c / hm) * rowH * 0.4;
      ctx.fillRect(hx - 10 * u, y + rowH / 2 - 14 * u - hh, 20 * u, hh);
    });
    if (avg) {
      const ax = x0 + ((avg - 1) / Math.max(1, max - 1)) * w0;
      ctx.beginPath();
      ctx.arc(ax, y + rowH / 2, 22 * u, 0, Math.PI * 2);
      ctx.fillStyle = th.accent;
      ctx.fill();
    }
    T(ctx, avg ? avg.toFixed(1) : '–', b.x + b.w * 0.9, y, b.w * 0.1, rowH, 38 * u, th.fg, 'right', 'middle', '700', 'JetBrains Mono');
  });
  if (s.labels) {
    T(ctx, `1 = ${s.labels[0]}`, b.x + b.w * 0.32, b.y + b.h - 40 * u, b.w * 0.3, 40 * u, 24 * u, th.muted, 'left', 'top', '400');
    T(ctx, `${max} = ${s.labels[1]}`, b.x + b.w * 0.58, b.y + b.h - 40 * u, b.w * 0.3, 40 * u, 24 * u, th.muted, 'right', 'top', '400');
  }
}

function ranking(ctx: CanvasRenderingContext2D, b: any, s: any, res: any, th: BoardTheme, u: number) {
  const opts: any[] = s.options ?? [];
  const scores: number[] = res.scores ?? opts.map(() => 0);
  const order = opts.map((_, i) => i).sort((x, y) => scores[y] - scores[x]);
  const max = Math.max(1, ...scores);
  const rowH = Math.min(110 * u, b.h / Math.max(1, opts.length));
  order.forEach((i, k) => {
    const y = b.y + k * rowH;
    T(ctx, `${k + 1}. ${opts[i].text}`, b.x, y, b.w * 0.35, rowH, 34 * u, th.fg, 'left', 'middle', '600');
    roundRect(ctx, b.x + b.w * 0.37, y + rowH * 0.2, (b.w * 0.55 * scores[i]) / max + 4, rowH * 0.6, 10 * u);
    ctx.fillStyle = TILE[i % TILE.length];
    ctx.fill();
    T(ctx, String(scores[i]), b.x + b.w * 0.92, y, b.w * 0.08, rowH, 30 * u, th.muted, 'right', 'middle', '700', 'JetBrains Mono');
  });
}

function ideas(ctx: CanvasRenderingContext2D, b: any, list: any[], th: BoardTheme, u: number) {
  if (!list.length) return waiting(ctx, b, 'Share your ideas from your phone', th, u);
  const cols = 3, gap = 20 * u;
  const cw = (b.w - gap * (cols - 1)) / cols, chh = 150 * u;
  list.slice(0, cols * Math.floor(b.h / (chh + gap))).forEach((idea, i) => {
    const x = b.x + (i % cols) * (cw + gap), y = b.y + Math.floor(i / cols) * (chh + gap);
    roundRect(ctx, x, y, cw, chh, 14 * u);
    ctx.fillStyle = th.panel;
    ctx.fill();
    fitText(ctx, idea.text, x + 20 * u, y + 14 * u, cw - 40 * u, chh - 60 * u, 32 * u, th.fg, 'left', 'top', '600');
    T(ctx, `▲ ${idea.votes}`, x + 20 * u, y + chh - 50 * u, cw - 40 * u, 40 * u, 26 * u, th.accent, 'left', 'middle', '700', 'JetBrains Mono');
  });
}

function qaBoard(ctx: CanvasRenderingContext2D, b: any, a: any, th: BoardTheme, u: number) {
  const list: any[] = (a.qa ?? []).filter((q: any) => !q.answered);
  if (!list.length) return waiting(ctx, b, 'Ask your questions from your phone', th, u);
  const rowH = 120 * u;
  list.slice(0, Math.floor(b.h / (rowH + 12 * u))).forEach((q, i) => {
    const y = b.y + i * (rowH + 12 * u);
    roundRect(ctx, b.x, y, b.w, rowH, 14 * u);
    ctx.fillStyle = th.panel;
    ctx.fill();
    T(ctx, `▲ ${q.votes}`, b.x + 20 * u, y, 140 * u, rowH, 34 * u, th.accent, 'left', 'middle', '700', 'JetBrains Mono');
    fitText(ctx, q.text, b.x + 170 * u, y + 10 * u, b.w - 400 * u, rowH - 20 * u, 36 * u, th.fg, 'left', 'middle', '600');
    T(ctx, q.name || '', b.x + b.w - 230 * u, y, 210 * u, rowH, 24 * u, th.muted, 'right', 'middle', '400');
  });
}

function spinner(ctx: CanvasRenderingContext2D, b: any, s: any, a: any, th: BoardTheme, u: number, now: number) {
  const entries: string[] = s.entries?.length ? s.entries : ['Join to take part'];
  const n = entries.length;
  const r = Math.min(b.w * 0.38, b.h * 0.48);
  const cx = b.x + b.w * 0.4, cy = b.y + b.h / 2;
  const spin = a.spin;
  let angle = 0;
  if (spin) {
    const k = Math.max(0, entries.indexOf(spin.winner));
    // The wheel lands with the winner under the pointer (at the right) after 5 seconds.
    const final = 10 * Math.PI * 2 - ((k + 0.5) / n) * Math.PI * 2;
    const t = Math.min(1, (now - spin.at) / 5000);
    angle = final * (1 - Math.pow(1 - t, 3));
  }
  entries.forEach((e, i) => {
    const a0 = angle + (i / n) * Math.PI * 2, a1 = angle + ((i + 1) / n) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, a0, a1);
    ctx.closePath();
    ctx.fillStyle = TILE[i % TILE.length];
    ctx.fill();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((a0 + a1) / 2);
    T(ctx, e, r * 0.3, -20 * u, r * 0.66, 40 * u, Math.min(32 * u, (r * 2.4) / n), '#fff', 'right', 'middle', '700');
    ctx.restore();
  });
  ctx.beginPath();
  ctx.moveTo(cx + r + 6 * u, cy);
  ctx.lineTo(cx + r + 50 * u, cy - 24 * u);
  ctx.lineTo(cx + r + 50 * u, cy + 24 * u);
  ctx.closePath();
  ctx.fillStyle = th.fg;
  ctx.fill();
  const done = spin && now - spin.at > 5000;
  if (done) {
    T(ctx, '🎉', b.x + b.w * 0.82, b.y + b.h * 0.2, b.w * 0.18, 120 * u, 90 * u, th.fg, 'center', 'middle');
    fitText(ctx, spin.winner, b.x + b.w * 0.8, b.y + b.h * 0.35, b.w * 0.2, b.h * 0.3, 64 * u, th.good);
  }
  const winners: string[] = s.winners ?? [];
  if (winners.length > (done ? 1 : 0)) T(ctx, `Earlier: ${winners.slice(0, -1).join(', ')}`, b.x, b.y + b.h - 40 * u, b.w, 40 * u, 24 * u, th.muted, 'right', 'bottom', '400');
}

function pin(ctx: CanvasRenderingContext2D, b: any, s: any, res: any, th: BoardTheme, u: number, reveal: boolean) {
  const picture = img(s.image || '');
  if (!picture) return waiting(ctx, b, 'Tap the picture on your phone', th, u);
  const sc = Math.min(b.w / picture.naturalWidth, b.h / picture.naturalHeight);
  const w = picture.naturalWidth * sc, h = picture.naturalHeight * sc;
  const x = b.x + (b.w - w) / 2, y = b.y + (b.h - h) / 2;
  ctx.drawImage(picture, x, y, w, h);
  for (const [px, py] of res.pins ?? []) {
    ctx.beginPath();
    ctx.arc(x + px * w, y + py * h, 10 * u, 0, Math.PI * 2);
    ctx.fillStyle = '#f0883ecc';
    ctx.fill();
  }
  if (reveal && Array.isArray(res.correct) && res.correct.length === 3) {
    const [tx, ty, tr] = res.correct;
    ctx.beginPath();
    ctx.arc(x + tx * w, y + ty * h, tr * w, 0, Math.PI * 2);
    ctx.lineWidth = 6 * u;
    ctx.strokeStyle = th.good;
    ctx.stroke();
  }
}

function correctList(ctx: CanvasRenderingContext2D, b: any, s: any, res: any, th: BoardTheme, u: number) {
  let lines: string[] = [];
  if (s.type === 'order') lines = (res.correct as string[]).map((t, i) => `${i + 1}. ${t}`);
  if (s.type === 'match') lines = (res.correct as [string, string][]).map(([l, r]) => `${l}  →  ${r}`);
  if (s.type === 'categorise') lines = (res.correct as any[]).map((g) => `${g.name}: ${(g.items ?? []).join(', ')}`);
  T(ctx, `${res.correctCount ?? 0} got it right`, b.x, b.y, b.w, 50 * u, 32 * u, th.good, 'left', 'top', '700');
  drawText(ctx, lines.join('\n'), b.x, b.y + 70 * u, b.w, b.h - 70 * u, { font: 'Noto Sans', size: 40 * u, weight: '600', color: th.fg, align: 'left', valign: 'top', lineHeight: 1.5 });
}

function leaderboard(ctx: CanvasRenderingContext2D, b: any, a: any, th: BoardTheme, u: number, now: number) {
  const lb = a.leaderboard ?? {};
  const people: any[] = lb.people ?? [];
  const teams: any[] = lb.teams ?? [];
  T(ctx, a.phase === 'end' ? 'Final results' : 'Leaderboard', b.x, b.y, b.w, 90 * u, 64 * u, th.fg, 'center', 'top', '800');
  const top = b.y + 120 * u;
  if (a.phase === 'end' && people.length) {
    // Podium for the top three.
    const order = [1, 0, 2];
    const pw = Math.min(360 * u, b.w / 3.4);
    order.forEach((i, k) => {
      const p = people[i];
      if (!p) return;
      const hh = [340, 260, 200][i] * u;
      const x = b.x + b.w / 2 + (k - 1) * (pw + 30 * u) - pw / 2;
      const y = b.y + b.h - hh;
      roundRect(ctx, x, y, pw, hh, 14 * u);
      ctx.fillStyle = ['#d29922', '#8b949e', '#bf7a3f'][i];
      ctx.fill();
      T(ctx, `${p.rank}`, x, y + 10 * u, pw, 90 * u, 72 * u, '#ffffff', 'center', 'top', '800', 'JetBrains Mono');
      T(ctx, `${p.avatar} ${p.name}`, x - 20 * u, y - 110 * u, pw + 40 * u, 100 * u, 38 * u, th.fg, 'center', 'bottom', '700');
      T(ctx, `${Math.round(p.score)}`, x, y + hh - 70 * u, pw, 60 * u, 36 * u, '#ffffff', 'center', 'middle', '700', 'JetBrains Mono');
    });
    void now;
    return;
  }
  const split = teams.length ? 0.62 : 1;
  const rowH = Math.min(84 * u, (b.h - 120 * u) / Math.max(1, Math.min(10, people.length)));
  people.slice(0, 10).forEach((p, i) => {
    const y = top + i * rowH;
    roundRect(ctx, b.x, y, b.w * split - 20 * u, rowH - 10 * u, 12 * u);
    ctx.fillStyle = th.panel;
    ctx.fill();
    T(ctx, `${p.rank}`, b.x + 20 * u, y, 70 * u, rowH - 10 * u, 34 * u, th.muted, 'left', 'middle', '700', 'JetBrains Mono');
    T(ctx, `${p.avatar} ${p.name}`, b.x + 100 * u, y, b.w * split * 0.6, rowH - 10 * u, 34 * u, th.fg, 'left', 'middle', '700');
    T(ctx, `${Math.round(p.score)}${p.gain > 0 ? `  +${Math.round(p.gain)}` : ''}`, b.x, y, b.w * split - 50 * u, rowH - 10 * u, 32 * u, p.gain > 0 ? th.good : th.fg, 'right', 'middle', '700', 'JetBrains Mono');
  });
  if (teams.length) {
    const x = b.x + b.w * split;
    T(ctx, 'Teams', x, top - 10 * u, b.w * (1 - split), 50 * u, 32 * u, th.muted, 'left', 'top', '700');
    const max = Math.max(1, ...teams.map((t) => t.score));
    teams.forEach((t, i) => {
      const y = top + 50 * u + i * 90 * u;
      T(ctx, `${t.team} (${t.members})`, x, y, b.w * (1 - split), 40 * u, 30 * u, th.fg, 'left', 'top', '700');
      roundRect(ctx, x, y + 44 * u, (b.w * (1 - split) - 20 * u) * (t.score / max) + 4, 26 * u, 13 * u);
      ctx.fillStyle = TILE[i % TILE.length];
      ctx.fill();
    });
  }
}

/** Emoji reactions float up from the bottom right for three seconds. */
function reactions(ctx: CanvasRenderingContext2D, w: number, h: number, a: any, u: number, now: number) {
  for (const [at, emoji] of a.reactions ?? []) {
    const age = (now - at) / 3000;
    if (age < 0 || age > 1) continue;
    const seed = (at % 997) / 997;
    ctx.globalAlpha = 1 - age;
    T(ctx, emoji, w - 260 * u + seed * 200 * u + Math.sin(age * 9 + seed * 6) * 20 * u, h - age * h * 0.7 - 80 * u, 100 * u, 80 * u, 64 * u, '#fff', 'center', 'middle', '400');
    ctx.globalAlpha = 1;
  }
}
