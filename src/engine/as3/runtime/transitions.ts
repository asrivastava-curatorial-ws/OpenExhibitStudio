// fl.transitions: Tween (a property eased over frames or seconds) and the easing functions
// (None, Regular, Strong, Back, Elastic, Bounce; also as fl.motion.easing). Each easing takes
// (t, begin, change, duration), as Flash's do.

import { AS3Object, ctxOrNull, define } from './core';
import { Event, EventDispatcher, props } from './events';

type Ease = (t: number, b: number, c: number, d: number, ...extra: number[]) => number;

const linear: Ease = (t, b, c, d) => (c * t) / d + b;

export const easings: Record<string, Record<string, Ease>> = {
  None: { easeNone: linear, easeIn: linear, easeOut: linear, easeInOut: linear },
  Regular: {
    easeIn: (t, b, c, d) => c * (t /= d) * t + b,
    easeOut: (t, b, c, d) => -c * (t /= d) * (t - 2) + b,
    easeInOut: (t, b, c, d) => ((t /= d / 2) < 1 ? (c / 2) * t * t + b : (-c / 2) * (--t * (t - 2) - 1) + b),
  },
  Strong: {
    easeIn: (t, b, c, d) => c * (t /= d) * t * t * t * t + b,
    easeOut: (t, b, c, d) => c * ((t = t / d - 1) * t * t * t * t + 1) + b,
    easeInOut: (t, b, c, d) => ((t /= d / 2) < 1 ? (c / 2) * t * t * t * t * t + b : (c / 2) * ((t -= 2) * t * t * t * t + 2) + b),
  },
  Back: {
    easeIn: (t, b, c, d, s = 1.70158) => c * (t /= d) * t * ((s + 1) * t - s) + b,
    easeOut: (t, b, c, d, s = 1.70158) => c * ((t = t / d - 1) * t * ((s + 1) * t + s) + 1) + b,
    easeInOut: (t, b, c, d, s = 1.70158) => {
      if ((t /= d / 2) < 1) return (c / 2) * (t * t * (((s *= 1.525) + 1) * t - s)) + b;
      return (c / 2) * ((t -= 2) * t * (((s *= 1.525) + 1) * t + s) + 2) + b;
    },
  },
  Elastic: {
    easeIn: (t, b, c, d, a = 0, p = 0) => {
      if (t === 0) return b;
      if ((t /= d) === 1) return b + c;
      if (!p) p = d * 0.3;
      let s: number;
      if (!a || a < Math.abs(c)) {
        a = c;
        s = p / 4;
      } else s = (p / (2 * Math.PI)) * Math.asin(c / a);
      return -(a * Math.pow(2, 10 * (t -= 1)) * Math.sin(((t * d - s) * (2 * Math.PI)) / p)) + b;
    },
    easeOut: (t, b, c, d, a = 0, p = 0) => {
      if (t === 0) return b;
      if ((t /= d) === 1) return b + c;
      if (!p) p = d * 0.3;
      let s: number;
      if (!a || a < Math.abs(c)) {
        a = c;
        s = p / 4;
      } else s = (p / (2 * Math.PI)) * Math.asin(c / a);
      return a * Math.pow(2, -10 * t) * Math.sin(((t * d - s) * (2 * Math.PI)) / p) + c + b;
    },
    easeInOut: (t, b, c, d, a = 0, p = 0) => {
      if (t === 0) return b;
      if ((t /= d / 2) === 2) return b + c;
      if (!p) p = d * (0.3 * 1.5);
      let s: number;
      if (!a || a < Math.abs(c)) {
        a = c;
        s = p / 4;
      } else s = (p / (2 * Math.PI)) * Math.asin(c / a);
      if (t < 1) return -0.5 * (a * Math.pow(2, 10 * (t -= 1)) * Math.sin(((t * d - s) * (2 * Math.PI)) / p)) + b;
      return a * Math.pow(2, -10 * (t -= 1)) * Math.sin(((t * d - s) * (2 * Math.PI)) / p) * 0.5 + c + b;
    },
  },
  Bounce: {
    easeOut: (t, b, c, d) => {
      if ((t /= d) < 1 / 2.75) return c * (7.5625 * t * t) + b;
      if (t < 2 / 2.75) return c * (7.5625 * (t -= 1.5 / 2.75) * t + 0.75) + b;
      if (t < 2.5 / 2.75) return c * (7.5625 * (t -= 2.25 / 2.75) * t + 0.9375) + b;
      return c * (7.5625 * (t -= 2.625 / 2.75) * t + 0.984375) + b;
    },
    easeIn: (t, b, c, d) => c - easings.Bounce.easeOut(d - t, 0, c, d) + b,
    easeInOut: (t, b, c, d) => (t < d / 2 ? easings.Bounce.easeIn(t * 2, 0, c, d) * 0.5 + b : easings.Bounce.easeOut(t * 2 - d, 0, c, d) * 0.5 + c * 0.5 + b),
  },
};
// fl.motion.easing names (Quadratic, Cubic, Quartic, Quintic, Sine, Exponential, Circular, Linear).
easings.Linear = { easeNone: linear, easeIn: linear, easeOut: linear, easeInOut: linear };
easings.Quadratic = easings.Regular;
easings.Cubic = {
  easeIn: (t, b, c, d) => c * (t /= d) * t * t + b,
  easeOut: (t, b, c, d) => c * ((t = t / d - 1) * t * t + 1) + b,
  easeInOut: (t, b, c, d) => ((t /= d / 2) < 1 ? (c / 2) * t * t * t + b : (c / 2) * ((t -= 2) * t * t + 2) + b),
};
easings.Quartic = {
  easeIn: (t, b, c, d) => c * (t /= d) * t * t * t + b,
  easeOut: (t, b, c, d) => -c * ((t = t / d - 1) * t * t * t - 1) + b,
  easeInOut: (t, b, c, d) => ((t /= d / 2) < 1 ? (c / 2) * t * t * t * t + b : (-c / 2) * ((t -= 2) * t * t * t - 2) + b),
};
easings.Quintic = easings.Strong;
easings.Sine = {
  easeIn: (t, b, c, d) => -c * Math.cos((t / d) * (Math.PI / 2)) + c + b,
  easeOut: (t, b, c, d) => c * Math.sin((t / d) * (Math.PI / 2)) + b,
  easeInOut: (t, b, c, d) => (-c / 2) * (Math.cos((Math.PI * t) / d) - 1) + b,
};
easings.Exponential = {
  easeIn: (t, b, c, d) => (t === 0 ? b : c * Math.pow(2, 10 * (t / d - 1)) + b),
  easeOut: (t, b, c, d) => (t === d ? b + c : c * (-Math.pow(2, (-10 * t) / d) + 1) + b),
  easeInOut: (t, b, c, d) => {
    if (t === 0) return b;
    if (t === d) return b + c;
    if ((t /= d / 2) < 1) return (c / 2) * Math.pow(2, 10 * (t - 1)) + b;
    return (c / 2) * (-Math.pow(2, -10 * --t) + 2) + b;
  },
};
easings.Circular = {
  easeIn: (t, b, c, d) => -c * (Math.sqrt(1 - (t /= d) * t) - 1) + b,
  easeOut: (t, b, c, d) => c * Math.sqrt(1 - (t = t / d - 1) * t) + b,
  easeInOut: (t, b, c, d) => ((t /= d / 2) < 1 ? (-c / 2) * (Math.sqrt(1 - t * t) - 1) + b : (c / 2) * (Math.sqrt(1 - (t -= 2) * t) + 1) + b),
};

export class TweenEvent extends Event {
  static MOTION_CHANGE = 'motionChange';
  static MOTION_FINISH = 'motionFinish';
  static MOTION_LOOP = 'motionLoop';
  static MOTION_RESUME = 'motionResume';
  static MOTION_START = 'motionStart';
  static MOTION_STOP = 'motionStop';
  time: number;
  position: number;
  constructor(type: unknown, time: unknown = 0, position: unknown = 0, bubbles: unknown = false, cancelable: unknown = false) {
    super(type, bubbles, cancelable);
    this.time = Number(time);
    this.position = Number(position);
  }
  clone(): Event {
    return new TweenEvent(this._type, this.time, this.position, this._bubbles, this._cancelable);
  }
}

/** All running tweens of a movie, stepped by the player each frame. */
export const runningTweens = new Set<Tween>();

export class Tween extends EventDispatcher {
  obj: any;
  prop: string;
  func: Ease;
  begin: number;
  _finish: number;
  _change: number;
  _duration: number;
  useSeconds: boolean;
  looping = false;
  isPlaying = false;
  _time = 0;
  _position: number;
  _startedAt = 0;
  prevTime = 0;
  prevPos: number;
  _c = ctxOrNull();
  constructor(obj: unknown, prop: unknown, func: unknown, begin: unknown, finish: unknown, duration: unknown, useSeconds: unknown = false) {
    super();
    this.obj = obj;
    this.prop = String(prop);
    this.func = typeof func === 'function' ? (func as Ease) : linear;
    this.begin = Number(begin);
    this._finish = Number(finish);
    this._change = this._finish - this.begin;
    this._duration = Math.max(0, Number(duration));
    this.useSeconds = !!useSeconds;
    this._position = this.begin;
    this.prevPos = this.begin;
    this.start();
  }
  get time() { return this._time; }
  set time(t: number) {
    this.prevTime = this._time;
    if (t > this._duration) {
      if (this.looping) {
        this.rewind(t - this._duration);
        this.update();
        this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_LOOP, this._time, this._position));
      } else {
        if (this.useSeconds) {
          this._time = this._duration;
          this.update();
        }
        this.stop();
        this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_FINISH, this._time, this._position));
      }
    } else if (t < 0) {
      this.rewind();
      this.update();
    } else {
      this._time = t;
      this.update();
    }
  }
  get duration() { return this._duration; }
  set duration(v: number) { this._duration = v <= 0 ? Infinity : v; }
  get finish() { return this.begin + this._change; }
  set finish(v: number) { this._change = Number(v) - this.begin; }
  get position() { return this.getPosition(); }
  set position(p: number) { this.setPosition(p); }
  getPosition(t = this._time) {
    return this.func(t, this.begin, this._change, this._duration);
  }
  setPosition(p: number) {
    this.prevPos = this._position;
    if (this.obj) this.obj[this.prop] = this._position = Number(p);
    this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_CHANGE, this._time, this._position));
  }
  update() {
    this.setPosition(this.getPosition(this._time));
  }
  start() {
    this.rewind();
    this.startEnterFrame();
    this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_START, this._time, this._position));
  }
  stop() {
    this.stopEnterFrame();
    this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_STOP, this._time, this._position));
  }
  resume() {
    this.fixTime();
    this.startEnterFrame();
    this.dispatchEvent(new TweenEvent(TweenEvent.MOTION_RESUME, this._time, this._position));
  }
  rewind(t = 0) {
    this._time = t;
    this.fixTime();
    this.update();
  }
  fforward() {
    this.time = this._duration;
    this.fixTime();
  }
  nextFrame() {
    if (this.useSeconds) this.time = (this.now() - this._startedAt);
    else this.time = this._time + 1;
  }
  prevFrame() {
    if (!this.useSeconds) this.time = this._time - 1;
  }
  continueTo(finish: unknown, duration: unknown) {
    this.begin = this._position;
    this.finish = Number(finish);
    if (!Number.isNaN(Number(duration))) this.duration = Number(duration);
    this.start();
  }
  yoyo() {
    this.continueTo(this.begin, this._time);
  }
  private now() {
    const c = this._c ?? ctxOrNull();
    return c ? c.time : performance.now() / 1000;
  }
  private fixTime() {
    if (this.useSeconds) this._startedAt = this.now() - this._time;
  }
  private startEnterFrame() {
    this.isPlaying = true;
    runningTweens.add(this);
  }
  private stopEnterFrame() {
    this.isPlaying = false;
    runningTweens.delete(this);
  }
  /** One frame (the player calls this). */
  _step(c: unknown) {
    if (c !== (this._c ?? c)) return;
    this.nextFrame();
  }
}

export class TransitionManager extends EventDispatcher {
  constructor(public content: unknown = null) {
    super();
  }
  static start(content: unknown, _params: unknown) {
    return new TransitionManager(content);
  }
  startTransition(_params: unknown) {
    return null;
  }
}

/** Easing classes: Strong.easeOut … as static functions. */
function easingClass(name: string): any {
  const C = class extends AS3Object {} as any;
  Object.defineProperty(C, 'name', { value: name });
  for (const [k, f] of Object.entries(easings[name])) C[k] = f;
  return C;
}

for (const n of ['None', 'Regular', 'Strong', 'Back', 'Elastic', 'Bounce']) define(`fl.transitions.easing.${n}`, easingClass(n));
for (const n of ['Linear', 'Quadratic', 'Cubic', 'Quartic', 'Quintic', 'Sine', 'Exponential', 'Circular', 'Back', 'Elastic', 'Bounce']) define(`fl.motion.easing.${n}`, easingClass(n));
define('fl.transitions.Tween', Tween);
define('fl.transitions.TweenEvent', TweenEvent);
define('fl.transitions.TransitionManager', TransitionManager);
props(Tween, ['obj', 'prop', 'func', 'begin', 'useSeconds', 'looping', 'isPlaying', 'prevTime', 'prevPos']);
props(TweenEvent, ['time', 'position']);
