// flash.geom: Point, Rectangle, Matrix, ColorTransform, Transform (and a small Vector3D).

import { AS3Object, define } from './core';
import { props } from './events';

export class Point extends AS3Object {
  x: number;
  y: number;
  constructor(x: unknown = 0, y: unknown = 0) {
    super();
    this.x = Number(x);
    this.y = Number(y);
  }
  get length() { return Math.hypot(this.x, this.y); }
  add(p: Point) { return new Point(this.x + p.x, this.y + p.y); }
  subtract(p: Point) { return new Point(this.x - p.x, this.y - p.y); }
  clone() { return new Point(this.x, this.y); }
  copyFrom(p: Point) { this.x = p.x; this.y = p.y; }
  equals(p: Point) { return !!p && p.x === this.x && p.y === this.y; }
  normalize(thickness: unknown) {
    const l = this.length;
    if (l > 0) {
      const k = Number(thickness) / l;
      this.x *= k;
      this.y *= k;
    }
  }
  offset(dx: unknown, dy: unknown) { this.x += Number(dx); this.y += Number(dy); }
  setTo(x: unknown, y: unknown) { this.x = Number(x); this.y = Number(y); }
  toString() { return `(x=${this.x}, y=${this.y})`; }
  static distance(a: Point, b: Point) { return Math.hypot(a.x - b.x, a.y - b.y); }
  static interpolate(a: Point, b: Point, f: unknown) {
    const k = Number(f);
    return new Point(b.x + (a.x - b.x) * k, b.y + (a.y - b.y) * k);
  }
  static polar(len: unknown, angle: unknown) {
    return new Point(Number(len) * Math.cos(Number(angle)), Number(len) * Math.sin(Number(angle)));
  }
}

export class Rectangle extends AS3Object {
  x: number;
  y: number;
  width: number;
  height: number;
  constructor(x: unknown = 0, y: unknown = 0, width: unknown = 0, height: unknown = 0) {
    super();
    this.x = Number(x);
    this.y = Number(y);
    this.width = Number(width);
    this.height = Number(height);
  }
  get left() { return this.x; }
  set left(v) { this.width += this.x - v; this.x = v; }
  get right() { return this.x + this.width; }
  set right(v) { this.width = v - this.x; }
  get top() { return this.y; }
  set top(v) { this.height += this.y - v; this.y = v; }
  get bottom() { return this.y + this.height; }
  set bottom(v) { this.height = v - this.y; }
  get topLeft() { return new Point(this.x, this.y); }
  set topLeft(p: Point) { this.left = p.x; this.top = p.y; }
  get bottomRight() { return new Point(this.right, this.bottom); }
  set bottomRight(p: Point) { this.right = p.x; this.bottom = p.y; }
  get size() { return new Point(this.width, this.height); }
  set size(p: Point) { this.width = p.x; this.height = p.y; }
  clone() { return new Rectangle(this.x, this.y, this.width, this.height); }
  copyFrom(r: Rectangle) { this.x = r.x; this.y = r.y; this.width = r.width; this.height = r.height; }
  contains(x: unknown, y: unknown) {
    const px = Number(x), py = Number(y);
    return px >= this.x && py >= this.y && px < this.right && py < this.bottom;
  }
  containsPoint(p: Point) { return this.contains(p.x, p.y); }
  containsRect(r: Rectangle) {
    if (r.isEmpty()) return false;
    return r.x >= this.x && r.y >= this.y && r.right <= this.right && r.bottom <= this.bottom;
  }
  equals(r: Rectangle) { return !!r && r.x === this.x && r.y === this.y && r.width === this.width && r.height === this.height; }
  inflate(dx: unknown, dy: unknown) { const a = Number(dx), b = Number(dy); this.x -= a; this.width += 2 * a; this.y -= b; this.height += 2 * b; }
  inflatePoint(p: Point) { this.inflate(p.x, p.y); }
  intersection(r: Rectangle) {
    const x0 = Math.max(this.x, r.x), y0 = Math.max(this.y, r.y), x1 = Math.min(this.right, r.right), y1 = Math.min(this.bottom, r.bottom);
    return x1 <= x0 || y1 <= y0 ? new Rectangle() : new Rectangle(x0, y0, x1 - x0, y1 - y0);
  }
  intersects(r: Rectangle) { return !this.intersection(r).isEmpty(); }
  isEmpty() { return !(this.width > 0) || !(this.height > 0); }
  offset(dx: unknown, dy: unknown) { this.x += Number(dx); this.y += Number(dy); }
  offsetPoint(p: Point) { this.offset(p.x, p.y); }
  setEmpty() { this.x = this.y = this.width = this.height = 0; }
  setTo(x: unknown, y: unknown, w: unknown, h: unknown) { this.x = Number(x); this.y = Number(y); this.width = Number(w); this.height = Number(h); }
  union(r: Rectangle) {
    if (this.isEmpty()) return r.clone();
    if (r.isEmpty()) return this.clone();
    const x0 = Math.min(this.x, r.x), y0 = Math.min(this.y, r.y);
    return new Rectangle(x0, y0, Math.max(this.right, r.right) - x0, Math.max(this.bottom, r.bottom) - y0);
  }
  toString() { return `(x=${this.x}, y=${this.y}, w=${this.width}, h=${this.height})`; }
}

export class Matrix extends AS3Object {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
  constructor(a: unknown = 1, b: unknown = 0, c: unknown = 0, d: unknown = 1, tx: unknown = 0, ty: unknown = 0) {
    super();
    this.a = Number(a);
    this.b = Number(b);
    this.c = Number(c);
    this.d = Number(d);
    this.tx = Number(tx);
    this.ty = Number(ty);
  }
  static from(m: readonly number[]) {
    return new Matrix(m[0], m[1], m[2], m[3], m[4], m[5]);
  }
  toArray(): [number, number, number, number, number, number] {
    return [this.a, this.b, this.c, this.d, this.tx, this.ty];
  }
  clone() { return new Matrix(this.a, this.b, this.c, this.d, this.tx, this.ty); }
  copyFrom(m: Matrix) { this.setTo(m.a, m.b, m.c, m.d, m.tx, m.ty); }
  setTo(a: unknown, b: unknown, c: unknown, d: unknown, tx: unknown, ty: unknown) {
    this.a = Number(a); this.b = Number(b); this.c = Number(c); this.d = Number(d); this.tx = Number(tx); this.ty = Number(ty);
  }
  /** This matrix followed by m. */
  concat(m: Matrix) {
    const a = this.a * m.a + this.b * m.c, b = this.a * m.b + this.b * m.d;
    const c = this.c * m.a + this.d * m.c, d = this.c * m.b + this.d * m.d;
    const tx = this.tx * m.a + this.ty * m.c + m.tx, ty = this.tx * m.b + this.ty * m.d + m.ty;
    this.setTo(a, b, c, d, tx, ty);
  }
  createBox(sx: unknown, sy: unknown, rotation: unknown = 0, tx: unknown = 0, ty: unknown = 0) {
    const r = Number(rotation), cos = Math.cos(r), sin = Math.sin(r);
    this.setTo(cos * Number(sx), sin * Number(sy), -sin * Number(sx), cos * Number(sy), tx, ty);
  }
  createGradientBox(w: unknown, h: unknown, rotation: unknown = 0, tx: unknown = 0, ty: unknown = 0) {
    const W = Number(w), H = Number(h), r = Number(rotation);
    const cos = Math.cos(r), sin = Math.sin(r);
    this.setTo((cos * W) / 1638.4, (sin * H) / 1638.4, (-sin * W) / 1638.4, (cos * H) / 1638.4, Number(tx) + W / 2, Number(ty) + H / 2);
  }
  deltaTransformPoint(p: Point) { return new Point(this.a * p.x + this.c * p.y, this.b * p.x + this.d * p.y); }
  transformPoint(p: Point) { return new Point(this.a * p.x + this.c * p.y + this.tx, this.b * p.x + this.d * p.y + this.ty); }
  identity() { this.setTo(1, 0, 0, 1, 0, 0); }
  invert() {
    const det = this.a * this.d - this.b * this.c;
    if (!det) {
      this.setTo(0, 0, 0, 0, -this.tx, -this.ty);
      return;
    }
    const a = this.d / det, b = -this.b / det, c = -this.c / det, d = this.a / det;
    this.setTo(a, b, c, d, -(a * this.tx + c * this.ty), -(b * this.tx + d * this.ty));
  }
  rotate(angle: unknown) {
    const r = Number(angle), cos = Math.cos(r), sin = Math.sin(r);
    this.concat(new Matrix(cos, sin, -sin, cos, 0, 0));
  }
  scale(sx: unknown, sy: unknown) { this.concat(new Matrix(Number(sx), 0, 0, Number(sy), 0, 0)); }
  translate(dx: unknown, dy: unknown) { this.tx += Number(dx); this.ty += Number(dy); }
  toString() { return `(a=${this.a}, b=${this.b}, c=${this.c}, d=${this.d}, tx=${this.tx}, ty=${this.ty})`; }
}

export class ColorTransform extends AS3Object {
  redMultiplier: number;
  greenMultiplier: number;
  blueMultiplier: number;
  alphaMultiplier: number;
  redOffset: number;
  greenOffset: number;
  blueOffset: number;
  alphaOffset: number;
  constructor(rm: unknown = 1, gm: unknown = 1, bm: unknown = 1, am: unknown = 1, ro: unknown = 0, go: unknown = 0, bo: unknown = 0, ao: unknown = 0) {
    super();
    this.redMultiplier = Number(rm);
    this.greenMultiplier = Number(gm);
    this.blueMultiplier = Number(bm);
    this.alphaMultiplier = Number(am);
    this.redOffset = Number(ro);
    this.greenOffset = Number(go);
    this.blueOffset = Number(bo);
    this.alphaOffset = Number(ao);
  }
  get color() {
    return ((this.redOffset & 255) << 16) | ((this.greenOffset & 255) << 8) | (this.blueOffset & 255);
  }
  set color(v: number) {
    this.redMultiplier = this.greenMultiplier = this.blueMultiplier = 0;
    this.redOffset = (v >> 16) & 255;
    this.greenOffset = (v >> 8) & 255;
    this.blueOffset = v & 255;
  }
  concat(s: ColorTransform) {
    this.redOffset += s.redOffset * this.redMultiplier;
    this.greenOffset += s.greenOffset * this.greenMultiplier;
    this.blueOffset += s.blueOffset * this.blueMultiplier;
    this.alphaOffset += s.alphaOffset * this.alphaMultiplier;
    this.redMultiplier *= s.redMultiplier;
    this.greenMultiplier *= s.greenMultiplier;
    this.blueMultiplier *= s.blueMultiplier;
    this.alphaMultiplier *= s.alphaMultiplier;
  }
  clone() {
    return new ColorTransform(this.redMultiplier, this.greenMultiplier, this.blueMultiplier, this.alphaMultiplier, this.redOffset, this.greenOffset, this.blueOffset, this.alphaOffset);
  }
  isIdentity() {
    return this.redMultiplier === 1 && this.greenMultiplier === 1 && this.blueMultiplier === 1 && this.alphaMultiplier === 1 && !this.redOffset && !this.greenOffset && !this.blueOffset && !this.alphaOffset;
  }
  toString() {
    return `(redMultiplier=${this.redMultiplier}, greenMultiplier=${this.greenMultiplier}, blueMultiplier=${this.blueMultiplier}, alphaMultiplier=${this.alphaMultiplier}, redOffset=${this.redOffset}, greenOffset=${this.greenOffset}, blueOffset=${this.blueOffset}, alphaOffset=${this.alphaOffset})`;
  }
}

/** A display object's transform (matrix and colour as copies, like Flash). */
export class Transform extends AS3Object {
  constructor(public _o: any) {
    super();
  }
  get matrix() { return Matrix.from(this._o._m); }
  set matrix(m: Matrix) { this._o._setMatrix(m.toArray(), true); }
  get colorTransform() { return this._o._ct.clone(); }
  set colorTransform(c: ColorTransform) { this._o._setColor(c.clone(), true); }
  get concatenatedMatrix() { return Matrix.from(this._o._toStageMatrix()); }
  get concatenatedColorTransform() {
    const c = new ColorTransform();
    for (let o = this._o; o; o = o._parent) {
      const k = o._ct.clone();
      k.concat(c);
      c.redMultiplier = k.redMultiplier; c.greenMultiplier = k.greenMultiplier; c.blueMultiplier = k.blueMultiplier; c.alphaMultiplier = k.alphaMultiplier;
      c.redOffset = k.redOffset; c.greenOffset = k.greenOffset; c.blueOffset = k.blueOffset; c.alphaOffset = k.alphaOffset;
    }
    return c;
  }
  get pixelBounds() { return this._o.getBounds(this._o.stage ?? this._o); }
}

export class Vector3D extends AS3Object {
  static X_AXIS = new Vector3D(1, 0, 0);
  static Y_AXIS = new Vector3D(0, 1, 0);
  static Z_AXIS = new Vector3D(0, 0, 1);
  constructor(public x: number = 0, public y: number = 0, public z: number = 0, public w: number = 0) {
    super();
  }
  get length() { return Math.hypot(this.x, this.y, this.z); }
  get lengthSquared() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  add(v: Vector3D) { return new Vector3D(this.x + v.x, this.y + v.y, this.z + v.z); }
  subtract(v: Vector3D) { return new Vector3D(this.x - v.x, this.y - v.y, this.z - v.z); }
  dotProduct(v: Vector3D) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  crossProduct(v: Vector3D) { return new Vector3D(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x, 1); }
  normalize() { const l = this.length; if (l) { this.x /= l; this.y /= l; this.z /= l; } return l; }
  scaleBy(s: number) { this.x *= s; this.y *= s; this.z *= s; }
  negate() { this.x = -this.x; this.y = -this.y; this.z = -this.z; }
  clone() { return new Vector3D(this.x, this.y, this.z, this.w); }
  equals(v: Vector3D, all = false) { return this.x === v.x && this.y === v.y && this.z === v.z && (!all || this.w === v.w); }
  static distance(a: Vector3D, b: Vector3D) { return a.subtract(b).length; }
  static angleBetween(a: Vector3D, b: Vector3D) { return Math.acos(Math.max(-1, Math.min(1, a.dotProduct(b) / (a.length * b.length || 1)))); }
  toString() { return `Vector3D(${this.x}, ${this.y}, ${this.z})`; }
}

props(Point, ['x', 'y']);
props(Rectangle, ['x', 'y', 'width', 'height']);
props(Matrix, ['a', 'b', 'c', 'd', 'tx', 'ty']);
props(ColorTransform, ['redMultiplier', 'greenMultiplier', 'blueMultiplier', 'alphaMultiplier', 'redOffset', 'greenOffset', 'blueOffset', 'alphaOffset']);
props(Vector3D, ['x', 'y', 'z', 'w']);
define('flash.geom.Point', Point);
define('flash.geom.Rectangle', Rectangle);
define('flash.geom.Matrix', Matrix);
define('flash.geom.ColorTransform', ColorTransform);
define('flash.geom.Transform', Transform);
define('flash.geom.Vector3D', Vector3D);
