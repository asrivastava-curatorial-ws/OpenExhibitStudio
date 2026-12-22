// flash.events: events and the dispatcher with capture, target and bubble phases through the
// display list (display objects pass their parents to dispatchEvent through `_eventParent`).

import { AS3Object, ArgumentError, ctxOrNull, define } from './core';

export class Event extends AS3Object {
  static ACTIVATE = 'activate';
  static ADDED = 'added';
  static ADDED_TO_STAGE = 'addedToStage';
  static CANCEL = 'cancel';
  static CHANGE = 'change';
  static CLEAR = 'clear';
  static CLOSE = 'close';
  static COMPLETE = 'complete';
  static CONNECT = 'connect';
  static COPY = 'copy';
  static CUT = 'cut';
  static DEACTIVATE = 'deactivate';
  static ENTER_FRAME = 'enterFrame';
  static EXIT_FRAME = 'exitFrame';
  static FRAME_CONSTRUCTED = 'frameConstructed';
  static FULLSCREEN = 'fullScreen';
  static ID3 = 'id3';
  static INIT = 'init';
  static MOUSE_LEAVE = 'mouseLeave';
  static OPEN = 'open';
  static PASTE = 'paste';
  static REMOVED = 'removed';
  static REMOVED_FROM_STAGE = 'removedFromStage';
  static RENDER = 'render';
  static RESIZE = 'resize';
  static SCROLL = 'scroll';
  static SELECT = 'select';
  static SELECT_ALL = 'selectAll';
  static SOUND_COMPLETE = 'soundComplete';
  static TAB_CHILDREN_CHANGE = 'tabChildrenChange';
  static TAB_ENABLED_CHANGE = 'tabEnabledChange';
  static TAB_INDEX_CHANGE = 'tabIndexChange';
  static UNLOAD = 'unload';

  _type: string;
  _bubbles: boolean;
  _cancelable: boolean;
  _target: any = null;
  _current: any = null;
  _phase = 0;
  _stop = 0;
  _prevented = false;

  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false) {
    super();
    this._type = String(type);
    this._bubbles = !!bubbles;
    this._cancelable = !!cancelable;
  }
  get type() { return this._type; }
  get bubbles() { return this._bubbles; }
  get cancelable() { return this._cancelable; }
  get target() { return this._target; }
  get currentTarget() { return this._current; }
  get eventPhase() { return this._phase; }
  clone(): Event {
    return new Event(this._type, this._bubbles, this._cancelable);
  }
  stopPropagation() {
    this._stop = Math.max(this._stop, 1);
  }
  stopImmediatePropagation() {
    this._stop = 2;
  }
  preventDefault() {
    if (this._cancelable) this._prevented = true;
  }
  isDefaultPrevented() {
    return this._prevented;
  }
  formatToString(className: string, ...props: string[]) {
    return `[${className}${props.map((p) => ` ${p}=${JSON.stringify((this as any)[p]) ?? (this as any)[p]}`).join('')}]`;
  }
  toString() {
    return this.formatToString(this.constructor.name.replace(/^_+/, '') || 'Event', 'type', 'bubbles', 'cancelable', 'eventPhase');
  }
}

export class EventPhase extends AS3Object {
  static CAPTURING_PHASE = 1;
  static AT_TARGET = 2;
  static BUBBLING_PHASE = 3;
}

export class MouseEvent extends Event {
  static CLICK = 'click';
  static CONTEXT_MENU = 'contextMenu';
  static DOUBLE_CLICK = 'doubleClick';
  static MIDDLE_CLICK = 'middleClick';
  static MIDDLE_MOUSE_DOWN = 'middleMouseDown';
  static MIDDLE_MOUSE_UP = 'middleMouseUp';
  static MOUSE_DOWN = 'mouseDown';
  static MOUSE_MOVE = 'mouseMove';
  static MOUSE_OUT = 'mouseOut';
  static MOUSE_OVER = 'mouseOver';
  static MOUSE_UP = 'mouseUp';
  static MOUSE_WHEEL = 'mouseWheel';
  static RELEASE_OUTSIDE = 'releaseOutside';
  static RIGHT_CLICK = 'rightClick';
  static RIGHT_MOUSE_DOWN = 'rightMouseDown';
  static RIGHT_MOUSE_UP = 'rightMouseUp';
  static ROLL_OUT = 'rollOut';
  static ROLL_OVER = 'rollOver';

  localX: number;
  localY: number;
  relatedObject: any;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  buttonDown: boolean;
  delta: number;
  commandKey = false;
  controlKey = false;
  clickCount = 0;
  isRelatedObjectInaccessible = false;
  _stageX = NaN;
  _stageY = NaN;

  constructor(type: unknown, bubbles: unknown = true, cancelable: unknown = false, localX: unknown = NaN, localY: unknown = NaN, relatedObject: unknown = null, ctrlKey: unknown = false, altKey: unknown = false, shiftKey: unknown = false, buttonDown: unknown = false, delta: unknown = 0) {
    super(type, bubbles, cancelable);
    this.localX = Number(localX);
    this.localY = Number(localY);
    this.relatedObject = relatedObject;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
    this.buttonDown = !!buttonDown;
    this.delta = Number(delta) | 0;
  }
  get stageX() {
    if (!Number.isNaN(this._stageX)) return this._stageX;
    const t = this._target;
    if (t?.localToGlobal && !Number.isNaN(this.localX)) return t._toStage(this.localX, this.localY)[0];
    return NaN;
  }
  get stageY() {
    if (!Number.isNaN(this._stageY)) return this._stageY;
    const t = this._target;
    if (t?.localToGlobal && !Number.isNaN(this.localY)) return t._toStage(this.localX, this.localY)[1];
    return NaN;
  }
  updateAfterEvent() {}
  clone(): Event {
    const e = new MouseEvent(this._type, this._bubbles, this._cancelable, this.localX, this.localY, this.relatedObject, this.ctrlKey, this.altKey, this.shiftKey, this.buttonDown, this.delta);
    e._stageX = this._stageX;
    e._stageY = this._stageY;
    return e;
  }
  toString() {
    return this.formatToString('MouseEvent', 'type', 'bubbles', 'cancelable', 'eventPhase', 'localX', 'localY', 'stageX', 'stageY', 'relatedObject', 'ctrlKey', 'altKey', 'shiftKey', 'buttonDown', 'delta');
  }
}

export class KeyboardEvent extends Event {
  static KEY_DOWN = 'keyDown';
  static KEY_UP = 'keyUp';
  charCode: number;
  keyCode: number;
  keyLocation: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  commandKey = false;
  controlKey = false;
  constructor(type: unknown, bubbles: unknown = true, cancelable: unknown = false, charCode: unknown = 0, keyCode: unknown = 0, keyLocation: unknown = 0, ctrlKey: unknown = false, altKey: unknown = false, shiftKey: unknown = false) {
    super(type, bubbles, cancelable);
    this.charCode = Number(charCode) >>> 0;
    this.keyCode = Number(keyCode) >>> 0;
    this.keyLocation = Number(keyLocation) >>> 0;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
  }
  updateAfterEvent() {}
  clone(): Event {
    return new KeyboardEvent(this._type, this._bubbles, this._cancelable, this.charCode, this.keyCode, this.keyLocation, this.ctrlKey, this.altKey, this.shiftKey);
  }
  toString() {
    return this.formatToString('KeyboardEvent', 'type', 'bubbles', 'cancelable', 'eventPhase', 'charCode', 'keyCode', 'keyLocation', 'ctrlKey', 'altKey', 'shiftKey');
  }
}

export class TimerEvent extends Event {
  static TIMER = 'timer';
  static TIMER_COMPLETE = 'timerComplete';
  updateAfterEvent() {}
  clone(): Event {
    return new TimerEvent(this._type, this._bubbles, this._cancelable);
  }
}

export class TextEvent extends Event {
  static LINK = 'link';
  static TEXT_INPUT = 'textInput';
  text: string;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, text: unknown = '') {
    super(type, bubbles, cancelable);
    this.text = String(text);
  }
  clone(): Event {
    return new TextEvent(this._type, this._bubbles, this._cancelable, this.text);
  }
}

export class ErrorEvent extends TextEvent {
  static ERROR = 'error';
  errorID: number;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, text: unknown = '', id: unknown = 0) {
    super(type, bubbles, cancelable, text);
    this.errorID = Number(id) | 0;
  }
  clone(): Event {
    return new ErrorEvent(this._type, this._bubbles, this._cancelable, this.text, this.errorID);
  }
}

export class IOErrorEvent extends ErrorEvent {
  static IO_ERROR = 'ioError';
  clone(): Event {
    return new IOErrorEvent(this._type, this._bubbles, this._cancelable, this.text, this.errorID);
  }
}

export class SecurityErrorEvent extends ErrorEvent {
  static SECURITY_ERROR = 'securityError';
}

export class AsyncErrorEvent extends ErrorEvent {
  static ASYNC_ERROR = 'asyncError';
}

export class UncaughtErrorEvent extends ErrorEvent {
  static UNCAUGHT_ERROR = 'uncaughtError';
  error: unknown;
  constructor(type: unknown = 'uncaughtError', bubbles: unknown = true, cancelable: unknown = true, error: unknown = null) {
    super(type, bubbles, cancelable, String(error));
    this.error = error;
  }
}

export class ProgressEvent extends Event {
  static PROGRESS = 'progress';
  static SOCKET_DATA = 'socketData';
  bytesLoaded: number;
  bytesTotal: number;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, bytesLoaded: unknown = 0, bytesTotal: unknown = 0) {
    super(type, bubbles, cancelable);
    this.bytesLoaded = Number(bytesLoaded);
    this.bytesTotal = Number(bytesTotal);
  }
  clone(): Event {
    return new ProgressEvent(this._type, this._bubbles, this._cancelable, this.bytesLoaded, this.bytesTotal);
  }
}

export class HTTPStatusEvent extends Event {
  static HTTP_STATUS = 'httpStatus';
  static HTTP_RESPONSE_STATUS = 'httpResponseStatus';
  status: number;
  responseURL = '';
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, status: unknown = 0) {
    super(type, bubbles, cancelable);
    this.status = Number(status) | 0;
  }
}

export class FocusEvent extends Event {
  static FOCUS_IN = 'focusIn';
  static FOCUS_OUT = 'focusOut';
  static KEY_FOCUS_CHANGE = 'keyFocusChange';
  static MOUSE_FOCUS_CHANGE = 'mouseFocusChange';
  relatedObject: any;
  shiftKey: boolean;
  keyCode: number;
  constructor(type: unknown, bubbles: unknown = true, cancelable: unknown = false, relatedObject: unknown = null, shiftKey: unknown = false, keyCode: unknown = 0) {
    super(type, bubbles, cancelable);
    this.relatedObject = relatedObject;
    this.shiftKey = !!shiftKey;
    this.keyCode = Number(keyCode) >>> 0;
  }
}

export class TouchEvent extends Event {
  static TOUCH_BEGIN = 'touchBegin';
  static TOUCH_END = 'touchEnd';
  static TOUCH_MOVE = 'touchMove';
  static TOUCH_OUT = 'touchOut';
  static TOUCH_OVER = 'touchOver';
  static TOUCH_ROLL_OUT = 'touchRollOut';
  static TOUCH_ROLL_OVER = 'touchRollOver';
  static TOUCH_TAP = 'touchTap';
  touchPointID: number;
  isPrimaryTouchPoint: boolean;
  localX: number;
  localY: number;
  sizeX: number;
  sizeY: number;
  pressure: number;
  relatedObject: any;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  _stageX = NaN;
  _stageY = NaN;
  constructor(type: unknown, bubbles: unknown = true, cancelable: unknown = false, touchPointID: unknown = 0, isPrimaryTouchPoint: unknown = false, localX: unknown = NaN, localY: unknown = NaN, sizeX: unknown = NaN, sizeY: unknown = NaN, pressure: unknown = NaN, relatedObject: unknown = null, ctrlKey: unknown = false, altKey: unknown = false, shiftKey: unknown = false) {
    super(type, bubbles, cancelable);
    this.touchPointID = Number(touchPointID) | 0;
    this.isPrimaryTouchPoint = !!isPrimaryTouchPoint;
    this.localX = Number(localX);
    this.localY = Number(localY);
    this.sizeX = Number(sizeX);
    this.sizeY = Number(sizeY);
    this.pressure = Number(pressure);
    this.relatedObject = relatedObject;
    this.ctrlKey = !!ctrlKey;
    this.altKey = !!altKey;
    this.shiftKey = !!shiftKey;
  }
  get stageX() { return this._stageX; }
  get stageY() { return this._stageY; }
  updateAfterEvent() {}
}

export class FullScreenEvent extends Event {
  static FULL_SCREEN = 'fullScreen';
  fullScreen: boolean;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, fullScreen: unknown = false) {
    super(type, bubbles, cancelable);
    this.fullScreen = !!fullScreen;
  }
}

export class StatusEvent extends Event {
  static STATUS = 'status';
  code: string;
  level: string;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, code: unknown = '', level: unknown = '') {
    super(type, bubbles, cancelable);
    this.code = String(code);
    this.level = String(level);
  }
}

export class NetStatusEvent extends Event {
  static NET_STATUS = 'netStatus';
  info: unknown;
  constructor(type: unknown, bubbles: unknown = false, cancelable: unknown = false, info: unknown = null) {
    super(type, bubbles, cancelable);
    this.info = info;
  }
}

export class DataEvent extends TextEvent {
  static DATA = 'data';
  static UPLOAD_COMPLETE_DATA = 'uploadCompleteData';
  get data() { return this.text; }
  set data(v) { this.text = String(v); }
}

/** Events every display object gets once a frame, listened to or not on the display list. */
export const BROADCAST = new Set(['enterFrame', 'exitFrame', 'frameConstructed', 'render', 'activate', 'deactivate']);

interface Listener {
  fn: Function;
  capture: boolean;
  priority: number;
}

export class EventDispatcher extends AS3Object {
  _listeners: Map<string, Listener[]> | null = null;
  _dispatchTarget: any;

  constructor(target: unknown = null) {
    super();
    this._dispatchTarget = target;
  }

  addEventListener(type: unknown, listener: unknown, useCapture: unknown = false, priority: unknown = 0, _useWeakReference: unknown = false) {
    if (typeof listener !== 'function') throw new ArgumentError('Error #2007: Parameter listener must be non-null.', 2007);
    const t = String(type), capture = !!useCapture, pri = Number(priority) | 0;
    this._listeners ??= new Map();
    const list = this._listeners.get(t) ?? [];
    if (list.some((l) => l.fn === listener && l.capture === capture)) return;
    let at = list.length;
    while (at > 0 && list[at - 1].priority < pri) at--;
    list.splice(at, 0, { fn: listener, capture, priority: pri });
    this._listeners.set(t, list);
    if (BROADCAST.has(t) && (this as any)._isDisplayObject) ctxOrNull()?.addBroadcast(this, t);
  }

  removeEventListener(type: unknown, listener: unknown, useCapture: unknown = false) {
    const t = String(type);
    const list = this._listeners?.get(t);
    if (!list) return;
    const i = list.findIndex((l) => l.fn === listener && l.capture === !!useCapture);
    if (i < 0) return;
    // A copy, so a dispatch in progress keeps its own list.
    const next = list.slice();
    next.splice(i, 1);
    if (next.length) this._listeners!.set(t, next);
    else {
      this._listeners!.delete(t);
      if (BROADCAST.has(t) && (this as any)._isDisplayObject) ctxOrNull()?.removeBroadcast(this, t);
    }
  }

  hasEventListener(type: unknown): boolean {
    return !!this._listeners?.get(String(type))?.length;
  }

  willTrigger(type: unknown): boolean {
    for (let o: any = this; o; o = o._eventParent) if (o.hasEventListener(type)) return true;
    return false;
  }

  /** Display objects: their parent (events go up the display list). */
  get _eventParent(): any {
    return null;
  }

  dispatchEvent(event: unknown): boolean {
    if (!(event instanceof Event)) throw new ArgumentError('Error #2007: Parameter event must be non-null.', 2007);
    let e = event;
    if (e._target) e = e.clone();
    const target = this._dispatchTarget ?? this;
    e._target = target;
    e._stop = 0;
    // The path up the display list (parents), for capture and bubble.
    const path: EventDispatcher[] = [];
    for (let p = (this as any)._eventParent; p; p = p._eventParent) path.push(p);
    // Capture: from the top down to the parent.
    for (let i = path.length - 1; i >= 0 && !e._stop; i--) path[i]._invoke(e, true, 1);
    if (!e._stop) this._invoke(e, false, 2);
    if (e._bubbles) for (let i = 0; i < path.length && !e._stop; i++) path[i]._invoke(e, false, 3);
    e._current = null;
    e._phase = 0;
    return !e._prevented;
  }

  _invoke(e: Event, capture: boolean, phase: number) {
    const list = this._listeners?.get(e._type);
    if (!list) return;
    e._current = this._dispatchTarget ?? this;
    e._phase = phase;
    for (const l of list) {
      if (l.capture !== capture) continue;
      const c = ctxOrNull();
      try {
        l.fn.call(null, e);
      } catch (err) {
        if (c) c.error(err, `${e._type} listener`);
        else throw err;
      }
      if (e._stop === 2) return;
    }
  }

}

/** Public data fields of runtime classes (the compiler resolves names against them). */
export function props(C: any, names: string[]) {
  Object.defineProperty(C, '$$props', { value: names, configurable: true });
}
props(MouseEvent, ['localX', 'localY', 'relatedObject', 'ctrlKey', 'altKey', 'shiftKey', 'buttonDown', 'delta', 'commandKey', 'controlKey', 'clickCount', 'isRelatedObjectInaccessible']);
props(KeyboardEvent, ['charCode', 'keyCode', 'keyLocation', 'ctrlKey', 'altKey', 'shiftKey', 'commandKey', 'controlKey']);
props(TextEvent, ['text']);
props(ErrorEvent, ['errorID']);
props(UncaughtErrorEvent, ['error']);
props(ProgressEvent, ['bytesLoaded', 'bytesTotal']);
props(HTTPStatusEvent, ['status', 'responseURL']);
props(FocusEvent, ['relatedObject', 'shiftKey', 'keyCode']);
props(TouchEvent, ['touchPointID', 'isPrimaryTouchPoint', 'localX', 'localY', 'sizeX', 'sizeY', 'pressure', 'relatedObject', 'ctrlKey', 'altKey', 'shiftKey']);
props(FullScreenEvent, ['fullScreen']);
props(StatusEvent, ['code', 'level']);
props(NetStatusEvent, ['info']);

define('flash.events.Event', Event);
define('flash.events.EventPhase', EventPhase);
define('flash.events.MouseEvent', MouseEvent);
define('flash.events.KeyboardEvent', KeyboardEvent);
define('flash.events.TimerEvent', TimerEvent);
define('flash.events.TextEvent', TextEvent);
define('flash.events.ErrorEvent', ErrorEvent);
define('flash.events.IOErrorEvent', IOErrorEvent);
define('flash.events.SecurityErrorEvent', SecurityErrorEvent);
define('flash.events.AsyncErrorEvent', AsyncErrorEvent);
define('flash.events.UncaughtErrorEvent', UncaughtErrorEvent);
define('flash.events.ProgressEvent', ProgressEvent);
define('flash.events.HTTPStatusEvent', HTTPStatusEvent);
define('flash.events.FocusEvent', FocusEvent);
define('flash.events.TouchEvent', TouchEvent);
define('flash.events.FullScreenEvent', FullScreenEvent);
define('flash.events.StatusEvent', StatusEvent);
define('flash.events.NetStatusEvent', NetStatusEvent);
define('flash.events.DataEvent', DataEvent);
define('flash.events.EventDispatcher', EventDispatcher);
const IEventDispatcher = function IEventDispatcher() {} as any;
IEventDispatcher.$$interface = true;
IEventDispatcher.$$extends = [];
define('flash.events.IEventDispatcher', IEventDispatcher);
(EventDispatcher as any).$$impl = [IEventDispatcher];
