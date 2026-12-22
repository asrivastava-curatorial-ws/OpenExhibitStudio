// Titles on film timelines: text, lower thirds (name and role on a bar, sliding in and out), credits
// that roll up, crawls along the bottom, and text typed in letter by letter. Drawn with the
// browser's own text shaping (every Indian script), at the timeline's size.

import type { TitleProps } from '../../shared/film';
import type { I18n } from '../../shared/model';
import { fontCss, localText, roundRect, wrap } from '../text';

export const TITLE_STYLES: [TitleProps['style'], string][] = [
  ['text', 'Text'], ['lower-third', 'Lower third'], ['scroll', 'Rolling credits'], ['crawl', 'Crawl'], ['typewriter', 'Typed in'],
];

export function defaultTitle(style: TitleProps['style'] = 'text', text: I18n = 'Title'): TitleProps {
  const base: TitleProps = { style, text, font: 'Noto Sans', size: 96, weight: 700, color: '#ffffff', align: 'centre', x: 0.5, y: 0.5, leading: 1.2, shadow: { color: '#000000', x: 0, y: 4, blur: 12 } };
  if (style === 'lower-third') Object.assign(base, { text: 'Name Surname', sub: 'Role', size: 64, align: 'left', x: 0.08, y: 0.8, box: { color: '#1f6febcc', pad: 24, radius: 6 }, shadow: undefined });
  if (style === 'scroll') Object.assign(base, { text: 'Credits\n\nA film by\nThe exhibition team', size: 56, weight: 500, y: 0.5 });
  if (style === 'crawl') Object.assign(base, { text: 'News and notices go along the bottom of the picture …', size: 48, weight: 500, y: 0.92, box: { color: '#000000aa', pad: 14, radius: 0 }, shadow: undefined });
  if (style === 'typewriter') Object.assign(base, { size: 72, weight: 500, text: 'Typed in, letter by letter' });
  return base;
}

const ease = (t: number) => t * t * (3 - 2 * t);

function graphemes(s: string): string[] {
  const Seg = (Intl as any).Segmenter;
  return Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), (x: any) => x.segment) : Array.from(s);
}

/**
 * Draws a title for frame `rel` of a clip `length` frames long (at `fps`) into a canvas of the
 * timeline's size × `scale`. The canvas is cleared first (transparent).
 */
export function drawTitle(ctx: CanvasRenderingContext2D, t: TitleProps, w: number, h: number, rel: number, length: number, fps: number, lang: string, scale = 1) {
  ctx.clearRect(0, 0, w, h);
  const text = localText(t.text, lang);
  const sub = t.sub ? localText(t.sub, lang) : '';
  const size = t.size * scale;
  ctx.font = fontCss({ font: t.font, size, weight: String(t.weight) });
  ctx.textBaseline = 'alphabetic';
  const lead = (t.leading ?? 1.2) * size;
  const align = t.align === 'centre' ? 'center' : t.align;
  ctx.textAlign = align as CanvasTextAlign;
  const maxW = w * 0.9;
  let lines = t.style === 'crawl' ? [text.replace(/\n/g, '   ')] : wrap(ctx, text, maxW);
  if (t.style === 'typewriter') {
    // Letters appear over the first half (up to 4 s).
    const all = graphemes(text);
    const shown = Math.floor(all.length * Math.min(1, rel / Math.min(length * 0.5, fps * 4)));
    lines = wrap(ctx, all.slice(0, shown).join(''), maxW);
  }
  let x = t.x * w;
  let y = t.y * h;
  let alpha = 1;
  let blockH = lines.length * lead;
  if (t.style === 'lower-third') {
    // Slides in from the left over 12 frames and out at the end.
    const k = Math.min(1, rel / 12, (length - rel) / 12);
    x -= (1 - ease(Math.max(0, k))) * w * 0.35;
    alpha = Math.max(0, Math.min(1, k * 1.5));
  }
  if (t.style === 'scroll') {
    // From below the frame to above it over the clip.
    const total = blockH + h;
    y = h - (rel / Math.max(1, length - 1)) * total + size;
  } else if (t.style === 'crawl') {
    const tw = ctx.measureText(lines[0]).width;
    const total = tw + w;
    ctx.textAlign = 'left';
    x = w - (rel / Math.max(1, (t.speed ?? length) - 1)) * total;
  } else {
    y -= blockH / 2 - size * 0.8;
  }
  ctx.globalAlpha = alpha;
  // A box behind (lower thirds, crawls, or any title with one).
  const subSize = size * 0.6;
  if (t.box) {
    const pad = t.box.pad * scale;
    let bw = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (sub) {
      ctx.font = fontCss({ font: t.font, size: subSize, weight: '400' });
      bw = Math.max(bw, ctx.measureText(sub).width);
      ctx.font = fontCss({ font: t.font, size, weight: String(t.weight) });
    }
    const bh = blockH + (sub ? subSize * 1.3 : 0);
    const left = t.style === 'crawl' ? 0 : ctx.textAlign === 'center' ? x - bw / 2 : ctx.textAlign === 'right' ? x - bw : x;
    const top = y - size * 0.9;
    ctx.fillStyle = t.box.color;
    if (t.style === 'crawl') ctx.fillRect(0, top - pad, w, bh + pad * 2);
    else {
      roundRect(ctx, left - pad, top - pad, bw + pad * 2, bh + pad * 2, t.box.radius * scale);
      ctx.fill();
    }
  }
  if (t.shadow) {
    ctx.shadowColor = t.shadow.color;
    ctx.shadowOffsetX = t.shadow.x * scale;
    ctx.shadowOffsetY = t.shadow.y * scale;
    ctx.shadowBlur = t.shadow.blur * scale;
  }
  ctx.fillStyle = t.color;
  if (t.tracking) (ctx as any).letterSpacing = `${t.tracking * scale}px`;
  lines.forEach((l, i) => {
    const ly = y + i * lead;
    if (t.outline && t.outline.width > 0) {
      ctx.lineWidth = t.outline.width * scale * 2;
      ctx.strokeStyle = t.outline.color;
      ctx.lineJoin = 'round';
      ctx.strokeText(l, x, ly);
    }
    ctx.fillText(l, x, ly);
  });
  if (sub) {
    ctx.font = fontCss({ font: t.font, size: subSize, weight: '400' });
    ctx.fillStyle = t.color;
    ctx.globalAlpha = alpha * 0.9;
    ctx.fillText(sub, x, y + blockH - lead + subSize * 1.4);
  }
  ctx.shadowColor = 'transparent';
  ctx.globalAlpha = 1;
  (ctx as any).letterSpacing = '0px';
}

/** Subtitles drawn at the bottom of the frame (white on a dark box). */
export function drawSubtitle(ctx: CanvasRenderingContext2D, text: string, w: number, h: number, scale = 1) {
  ctx.clearRect(0, 0, w, h);
  if (!text) return;
  const size = Math.round(h * 0.045);
  ctx.font = fontCss({ font: 'Noto Sans', size, weight: '500' });
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const lines = text.split('\n').flatMap((l) => wrap(ctx, l, w * 0.8));
  const lead = size * 1.3;
  const bottom = h * 0.92;
  lines.forEach((l, i) => {
    const y = bottom - (lines.length - 1 - i) * lead;
    const tw = ctx.measureText(l).width;
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(w / 2 - tw / 2 - size * 0.4, y - size * 1.0, tw + size * 0.8, size * 1.3);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(l, w / 2, y);
  });
  void scale;
}
