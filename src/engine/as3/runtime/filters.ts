// flash.filters: what the renderer draws (drop shadow, glow, blur, bevel, colour matrix; the
// others are kept so code that makes them runs, and are drawn as their closest match).

import type { AnimFilter } from '../../../shared/model';
import { AS3Object, define } from './core';
import { props } from './events';

export class BitmapFilter extends AS3Object {
  get _kind(): string {
    return '';
  }
  clone(): BitmapFilter {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
  }
}

export class BitmapFilterQuality extends AS3Object {
  static LOW = 1;
  static MEDIUM = 2;
  static HIGH = 3;
}
export class BitmapFilterType extends AS3Object {
  static FULL = 'full';
  static INNER = 'inner';
  static OUTER = 'outer';
}

export class DropShadowFilter extends BitmapFilter {
  constructor(public distance: number = 4, public angle: number = 45, public color: number = 0, public alpha: number = 1, public blurX: number = 4, public blurY: number = 4, public strength: number = 1, public quality: number = 1, public inner = false, public knockout = false, public hideObject = false) {
    super();
  }
  get _kind() { return 'shadow'; }
  clone() { return new DropShadowFilter(this.distance, this.angle, this.color, this.alpha, this.blurX, this.blurY, this.strength, this.quality, this.inner, this.knockout, this.hideObject); }
}

export class GlowFilter extends BitmapFilter {
  constructor(public color: number = 0xff0000, public alpha: number = 1, public blurX: number = 6, public blurY: number = 6, public strength: number = 2, public quality: number = 1, public inner = false, public knockout = false) {
    super();
  }
  get _kind() { return 'glow'; }
  clone() { return new GlowFilter(this.color, this.alpha, this.blurX, this.blurY, this.strength, this.quality, this.inner, this.knockout); }
}

export class BlurFilter extends BitmapFilter {
  constructor(public blurX: number = 4, public blurY: number = 4, public quality: number = 1) {
    super();
  }
  get _kind() { return 'blur'; }
  clone() { return new BlurFilter(this.blurX, this.blurY, this.quality); }
}

export class BevelFilter extends BitmapFilter {
  constructor(public distance: number = 4, public angle: number = 45, public highlightColor: number = 0xffffff, public highlightAlpha: number = 1, public shadowColor: number = 0, public shadowAlpha: number = 1, public blurX: number = 4, public blurY: number = 4, public strength: number = 1, public quality: number = 1, public type: string = 'inner', public knockout = false) {
    super();
  }
  get _kind() { return 'bevel'; }
  clone() { return new BevelFilter(this.distance, this.angle, this.highlightColor, this.highlightAlpha, this.shadowColor, this.shadowAlpha, this.blurX, this.blurY, this.strength, this.quality, this.type, this.knockout); }
}

export class ColorMatrixFilter extends BitmapFilter {
  _matrix: number[];
  constructor(matrix: unknown = null) {
    super();
    this._matrix = Array.isArray(matrix) ? matrix.map(Number) : [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
  }
  get matrix() { return [...this._matrix]; }
  set matrix(v: number[]) { this._matrix = Array.isArray(v) ? v.map(Number) : this._matrix; }
  get _kind() { return 'colorMatrix'; }
  clone() { return new ColorMatrixFilter(this._matrix); }
}

/** Glows and bevels with gradients: drawn as a glow (or bevel) in their strongest colour. */
export class GradientGlowFilter extends BitmapFilter {
  constructor(public distance: number = 4, public angle: number = 45, public colors: number[] = [], public alphas: number[] = [], public ratios: number[] = [], public blurX: number = 4, public blurY: number = 4, public strength: number = 1, public quality: number = 1, public type: string = 'inner', public knockout = false) {
    super();
  }
  get _kind() { return 'glow'; }
  get color() { return this.colors[this.colors.length - 1] ?? 0; }
  get alpha() { return this.alphas[this.alphas.length - 1] ?? 1; }
  get inner() { return this.type === 'inner'; }
}
export class GradientBevelFilter extends GradientGlowFilter {
  get _kind() { return 'bevel'; }
  get highlightColor() { return this.colors[0] ?? 0xffffff; }
  get highlightAlpha() { return this.alphas[0] ?? 1; }
  get shadowColor() { return this.colors[this.colors.length - 1] ?? 0; }
  get shadowAlpha() { return this.alphas[this.alphas.length - 1] ?? 1; }
}

/** Kept so code using them runs (not drawn). */
export class ConvolutionFilter extends BitmapFilter {
  constructor(public matrixX = 0, public matrixY = 0, public matrix: number[] | null = null, public divisor = 1, public bias = 0, public preserveAlpha = true, public clamp = true, public color = 0, public alpha = 0) {
    super();
  }
}
export class DisplacementMapFilter extends BitmapFilter {
  constructor(public mapBitmap: unknown = null, public mapPoint: unknown = null, public componentX = 0, public componentY = 0, public scaleX = 0, public scaleY = 0, public mode = 'wrap', public color = 0, public alpha = 0) {
    super();
  }
}
export class ShaderFilter extends BitmapFilter {}

/** A timeline element's filters as filter objects. */
export function fromAnimFilters(list: AnimFilter[] | undefined): BitmapFilter[] {
  const out: BitmapFilter[] = [];
  for (const f of list ?? []) {
    const color = (c: string) => parseInt(c.replace('#', '').slice(0, 6), 16) || 0;
    const alpha = (c: string) => (c.length === 9 ? parseInt(c.slice(7), 16) / 255 : 1);
    if (f.type === 'shadow') out.push(new DropShadowFilter(f.distance, f.angle, color(f.color), alpha(f.color), f.blur, f.blur));
    else if (f.type === 'glow') out.push(new GlowFilter(color(f.color), alpha(f.color), f.blur, f.blur, 2));
    else if (f.type === 'blur') out.push(new BlurFilter(f.blur, f.blur));
  }
  return out;
}

props(DropShadowFilter, ['distance', 'angle', 'color', 'alpha', 'blurX', 'blurY', 'strength', 'quality', 'inner', 'knockout', 'hideObject']);
props(GlowFilter, ['color', 'alpha', 'blurX', 'blurY', 'strength', 'quality', 'inner', 'knockout']);
props(BlurFilter, ['blurX', 'blurY', 'quality']);
props(BevelFilter, ['distance', 'angle', 'highlightColor', 'highlightAlpha', 'shadowColor', 'shadowAlpha', 'blurX', 'blurY', 'strength', 'quality', 'type', 'knockout']);
props(GradientGlowFilter, ['distance', 'angle', 'colors', 'alphas', 'ratios', 'blurX', 'blurY', 'strength', 'quality', 'type', 'knockout']);
for (const [n, C] of Object.entries({ BitmapFilter, BitmapFilterQuality, BitmapFilterType, DropShadowFilter, GlowFilter, BlurFilter, BevelFilter, ColorMatrixFilter, GradientGlowFilter, GradientBevelFilter, ConvolutionFilter, DisplacementMapFilter, ShaderFilter })) define(`flash.filters.${n}`, C);
