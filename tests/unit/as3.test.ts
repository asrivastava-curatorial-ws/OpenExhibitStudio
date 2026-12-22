// ActionScript 3: the compiler (classes, frame scripts, names, types, errors with lines) and the
// runtime it targets (display list, timelines, events, timers, tweens, collections), run headless.
import { describe, expect, it } from 'vitest';
import type { AnimElement, AnimLayer, Animation } from '../../src/shared/model';
import { AS3Player } from '../../src/engine/as3/player';
import { compileAnimation } from '../../src/engine/as3/project';
import { parse } from '../../src/engine/as3/parser';
import { Lexer } from '../../src/engine/as3/lexer';

let ids = 0;
const shape = (): AnimElement => ({ id: `s${++ids}`, kind: 'shape', paths: [{ d: 'M0 0 L10 0 L10 10 L0 10 Z', fill: '#ff0000' }] });

interface MovieSpec {
  /** Main timeline frame scripts, one per frame (frames without a script: ''). */
  frames?: string[];
  labels?: Record<number, string>;
  classes?: Record<string, string>;
  docClass?: string;
  library?: Animation['library'];
  /** Extra layers of the main timeline (under the actions layer). */
  layers?: AnimLayer[];
  fps?: number;
}

function movie(m: MovieSpec): Animation {
  const frames = m.frames ?? [''];
  const actions: AnimLayer = {
    id: 'LA', name: 'Actions', kind: 'normal', visible: true, locked: false,
    keyframes: frames.map((src, i) => ({ at: i, duration: 1, elements: [], ...(src ? { script: src } : {}), ...(m.labels?.[i] ? { label: m.labels[i] } : {}) })),
  };
  return {
    id: `M${++ids}`, name: 'Movie', width: 400, height: 300, fps: m.fps ?? 10, background: '#ffffff',
    timeline: { layers: [actions, ...(m.layers ?? [])] }, library: m.library ?? [], script: 'as3',
    docClass: m.docClass, classes: Object.entries(m.classes ?? {}).map(([path, source]) => ({ path, source })),
  };
}

function run(a: Animation, ticks = 0) {
  const out: string[] = [], errs: string[] = [];
  const p = new AS3Player(a, { image: () => null, trace: (t) => out.push(t), error: (t) => errs.push(t), vars: () => ({ score: 5 }), emit: (n, v) => out.push(`emit ${n} ${JSON.stringify(v)}`) }, { loop: true, autoplay: true, scripts: true });
  p.start();
  for (let i = 0; i < ticks; i++) p.update(1 / (a.fps || 10));
  return { out, errs, p };
}

describe('ActionScript lexer and parser', () => {
  it('tells regular expressions from division and reads numbers and strings', () => {
    const t = new Lexer('a = b / c; r = /x+\\/y/gi; n = 0x1F + 1.5e2; s = "q\\u0041"').all();
    expect(t.filter((x) => x.kind === 'regex').map((x) => [x.value, x.flags])).toEqual([['x+\\/y', 'gi']]);
    expect(t.filter((x) => x.kind === 'num').map((x) => x.num)).toEqual([31, 150]);
    expect(t.find((x) => x.kind === 'str')!.value).toBe('qA');
  });

  it('parses packages, classes, accessors, vectors and optional semicolons', () => {
    const p = parse(`package a.b {
      import flash.display.Sprite;
      public class C extends Sprite implements I {
        private static const N:int = 3
        public var list:Vector.<Vector.<int>> = new Vector.<Vector.<int>>()
        public function get x2():Number { return x * 2 }
        override public function toString():String { return "C" }
      }
    }`);
    const c = p.defs[0] as any;
    expect(c.kind).toBe('class');
    expect(c.pkg).toBe('a.b');
    expect(c.fields.map((f: any) => f.name)).toEqual(['N', 'list']);
    expect(c.methods.map((m: any) => `${m.accessor ?? ''}${m.name}`)).toEqual(['getx2', 'toString']);
  });

  it('reports a syntax error with its line', () => {
    expect(() => parse('var a = 1;\nvar b = (2 + ;\n')).toThrow(/expecting|not expected/);
    try {
      parse('var a = 1;\nvar b = (2 + ;\n');
    } catch (e: any) {
      expect(e.line).toBe(2);
    }
  });
});

describe('ActionScript frame scripts', () => {
  it('runs frame scripts with typed variables and their defaults', () => {
    const { out, errs } = run(movie({ frames: ['trace("hello", 1 + 2); var half:int = 7 / 2; trace(half); var a:int; var b:Number; var c:Boolean; var d:String; var e:Object; trace(a, b, c, d, e);'] }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['hello 3', '3', '0 NaN false null null']);
  });

  it('converts to int, uint, Number on assignment and compound assignment', () => {
    const { out } = run(movie({ frames: ['var i:int = 7.9; var u:uint = -1; var n:Number = "3.5"; i += 0.5; var s:String = 5; trace(i, u, n, s, typeof s);'] }));
    expect(out).toEqual(['7 4294967295 3.5 5 string']);
  });

  it('keeps frame variables and functions across frames, with labels and gotos', () => {
    const a = movie({
      frames: ['var count:int = 1; function bump():void { count++; } trace("f1");', 'bump(); trace("f2", count); gotoAndStop("end");', 'trace("f3", currentFrame, currentLabel, count);'],
      labels: { 2: 'end' },
    });
    const { out, p } = run(a, 4);
    expect(out).toEqual(['f1', 'f2 2', 'f3 3 end 2']);
    expect(p.playing).toBe(false);
  });

  it('counts enter frames, binds frame functions as listeners and removes them again', () => {
    const { out } = run(movie({
      frames: [`var n:int = 0;
        function onFrame(e:Event):void { n++; if (n == 3) { trace("three", this == root); removeEventListener(Event.ENTER_FRAME, onFrame); } }
        addEventListener(Event.ENTER_FRAME, onFrame);
        stop();`],
    }), 6);
    expect(out).toEqual(['three true']);
  });

  it('fires timers on show time', () => {
    const { out } = run(movie({
      frames: [`var t:Timer = new Timer(100, 2);
        t.addEventListener(TimerEvent.TIMER, function(e:TimerEvent):void { trace("tick", t.currentCount); });
        t.addEventListener(TimerEvent.TIMER_COMPLETE, function(e:TimerEvent):void { trace("done"); });
        t.start(); stop();`],
    }), 5);
    expect(out).toEqual(['tick 1', 'tick 2', 'done']);
  });

  it('sorts arrays with ActionScript options, sortOn, and splits strings', () => {
    const { out } = run(movie({
      frames: [`var a:Array = [10, 2, 33]; a.sort(Array.NUMERIC | Array.DESCENDING); trace(a);
        var b:Array = [{n:"b"}, {n:"a"}]; b.sortOn("n"); trace(b[0].n);
        var c:Array = ["b", "A", "c"]; c.sort(Array.CASEINSENSITIVE); trace(c.join("|"));
        var idx:Array = [3, 1, 2].sort(Array.RETURNINDEXEDARRAY); trace(idx);
        a.insertAt(1, 7); trace(a, a.removeAt(0));
        trace("a,b".split(",").length);`],
    }));
    expect(out).toEqual(['33,10,2', 'a', 'A|b|c', '1,2,0', '7,10,2 33', '2']);
  });

  it('uses objects as Dictionary keys, and loops with for-in and for each', () => {
    const { out, errs } = run(movie({
      frames: [`var d:Dictionary = new Dictionary(); var k1:Object = {}; var k2:Object = {};
        d[k1] = 1; d[k2] = 2; d["name"] = 4; var sum:int = 0; var n:int = 0;
        for (var k:* in d) { sum += d[k]; n++; }
        trace(d[k1], d[k2], sum, n, k1 in d); delete d[k1]; trace(k1 in d);
        var o:Object = {a: 1, b: 2}; var s:String = ""; for (var key:String in o) s += key; var t:int = 0; for each (var v:int in o) t += v; trace(s, t);`],
    }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['1 2 7 3 true', 'false', 'ab 3']);
  });

  it('catches errors by type, with Flash error numbers', () => {
    const { out } = run(movie({
      frames: [`try { var o:Object = null; o.foo(); } catch (e:RangeError) { trace("range"); } catch (e:TypeError) { trace("caught", e.errorID); } finally { trace("finally"); }
        try { throw new ArgumentError("bad", 7); } catch (e:Error) { trace(e.name, e.message, e.errorID, e is ArgumentError); }`],
    }));
    expect(out).toEqual(['caught 1009', 'finally', 'ArgumentError bad 7 true']);
  });

  it('has regular expressions, vectors and string conversions', () => {
    const { out } = run(movie({
      frames: [`var r:RegExp = /(\\d+)-(\\d+)/; var m:Array = r.exec("10-20"); trace(m[1], m[2]);
        var rx:RegExp = /a b # spaces
          c/x; trace(rx.test("abc"));
        var v:Vector.<int> = new Vector.<int>(3); v[1] = 5; trace(v.length, v[0], v[1], v is Vector.<int>);
        var w:Vector.<String> = new <String>["p", "q"]; trace(w.join("+"), int("12") + 1, String(null), Number("x"));`],
    }));
    expect(out).toEqual(['10 20', 'true', '3 0 5 true', 'p+q 13 null NaN']);
  });

  it('reports a misspelt name as a compile error with its frame and line', () => {
    const { errs, p } = run(movie({ frames: ['var a:int = 1;\ntrace(aa);'] }));
    expect(p.ok).toBe(false);
    expect(errs.join('\n')).toMatch(/Main timeline, layer Actions, frame 1, line 2: Error 1120: Access of undefined property aa/);
    const c = compileAnimation(movie({ frames: ['fooo();'] }));
    expect(c.errors[0]).toMatchObject({ code: 1180, line: 1 });
  });

  it('reports a frame variable that clashes with a property of MovieClip', () => {
    const c = compileAnimation(movie({ frames: ['var x:int = 3;'] }));
    expect(c.errors[0]).toMatchObject({ code: 1152 });
    expect(c.errors[0].message).toMatch(/flash\.display\.DisplayObject\.x/);
  });

  it('talks to the exhibit and reads its variables', () => {
    const { out } = run(movie({ frames: ['exhibit.emit("done", {n: 1}); trace(exhibit.get("score")); ExternalInterface.call("emit", "ext", 2);'] }));
    expect(out).toEqual(['emit done {"n":1}', '5', 'emit ext 2']);
  });
});

describe('ActionScript classes', () => {
  const shapes = {
    'game/IShape.as': 'package game { public interface IShape { function area():Number; } }',
    'game/Shape2.as': `package game {
      public class Shape2 implements IShape {
        public static var count:int = 0;
        protected var _name:String;
        public function Shape2(name:String) { _name = name; count++; }
        public function area():Number { return 0; }
        public function get name():String { return _name; }
        public function set name(v:String):void { _name = v.toUpperCase(); }
        public function describe():String { return name + " " + area(); }
      }
    }`,
    'game/Circle.as': `package game {
      public class Circle extends Shape2 {
        private var r:Number;
        public function Circle(r:Number) { super("circle"); this.r = r; }
        override public function area():Number { return Math.round(Math.PI * r * r); }
        override public function get name():String { return "(" + super.name + ")"; }
      }
    }`,
  };

  it('compiles packages with interfaces, inheritance, overrides, accessors and statics', () => {
    const { out, errs } = run(movie({ classes: shapes, frames: ['import game.*; var c:Circle = new Circle(2); trace(c.describe(), Shape2.count, c is IShape, c is Circle, (c as Shape2) != null, c as String); c.name = "disc"; trace(c.name);'] }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['(circle) 13 1 true true true null', '(DISC)']);
  });

  it('sets up fields before constructor bodies (a base constructor sees a derived field)', () => {
    const { out, errs } = run(movie({
      classes: {
        'Base.as': 'package { public class Base { public function Base() { init(); } protected function init():void {} } }',
        'Derived.as': 'package { public class Derived extends Base { private var speed:Number = 5; private var hits:int; override protected function init():void { trace("init", speed, hits); } } }',
      },
      frames: ['new Derived();'],
    }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['init 5 0']);
  });

  it('binds methods passed as listeners and keeps them removable', () => {
    const { out, errs } = run(movie({
      classes: {
        'Counter.as': `package {
          import flash.events.*;
          public class Counter extends EventDispatcher {
            public var n:int = 0;
            public function Counter() { addEventListener("hit", onHit); }
            private function onHit(e:Event):void { n++; if (n == 2) removeEventListener("hit", onHit); }
          }
        }`,
      },
      frames: ['var c:Counter = new Counter(); for (var i:int = 0; i < 5; i++) c.dispatchEvent(new Event("hit")); trace(c.n);'],
    }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['2']);
  });

  it('runs the document class with the stage there, and names runtime errors by file and line', () => {
    const { out, errs } = run(movie({
      docClass: 'Main',
      classes: {
        'Main.as': `package {
          import flash.display.MovieClip;
          public class Main extends MovieClip {
            public function Main() {
              trace("main", stage != null, currentFrame, stage.stageWidth);
              var o:Object = null;
              o.boom();
            }
          }
        }`,
      },
    }));
    expect(out).toEqual(['main true 1 400']);
    expect(errs.join('\n')).toMatch(/Error #1009.*Main\.as, line 7/);
  });

  it('reports a missing override and an unknown base class', () => {
    const c = compileAnimation(movie({ classes: { 'A.as': 'package { import flash.display.MovieClip; public class A extends MovieClip { public function play():void {} } }', 'B.as': 'package { public class B extends Nothing {} }' } }));
    const codes = c.errors.map((e) => e.code);
    expect(codes).toContain(1024);
    expect(codes).toContain(1017);
  });

  it('looks classes up by name', () => {
    const { out } = run(movie({
      classes: { 'pkg/Thing.as': 'package pkg { public class Thing { public var v:int = 3; } }' },
      frames: ['import flash.utils.*; var C:Class = getDefinitionByName("pkg.Thing") as Class; var t:Object = new C(); trace(t.v, getQualifiedClassName(t), getQualifiedClassName(1), getQualifiedClassName(new Sprite()));'],
    }));
    expect(out).toEqual(['3 pkg::Thing int flash.display::Sprite']);
  });
});

describe('ActionScript display list and timelines', () => {
  const ball = (): Animation['library'][number] => ({
    id: 'S1', name: 'Ball', kind: 'movieclip', linkage: 'Ball',
    timeline: { layers: [{ id: 'B1', name: 'Art', kind: 'normal', visible: true, locked: false, keyframes: [{ at: 0, duration: 2, elements: [shape()] }] }] },
  });

  it('adds and removes children with events', () => {
    const { out, errs } = run(movie({
      frames: [`var s:Sprite = new Sprite(); s.addEventListener(Event.ADDED_TO_STAGE, function(e:Event):void { trace("on stage"); });
        s.addEventListener(Event.REMOVED_FROM_STAGE, function(e:Event):void { trace("off stage"); });
        addChild(s); s.graphics.beginFill(0xff0000); s.graphics.drawRect(0, 0, 40, 20); s.graphics.endFill();
        s.x = 10; s.scaleX = 2; trace(s.width, s.height, getChildIndex(s), s.parent == this);
        removeChild(s); trace(s.stage); stop();`],
    }));
    expect(errs).toEqual([]);
    expect(out).toEqual(['on stage', '80 20 0 true', 'off stage', 'null']);
  });

  it('places named timeline instances; code takes over what it moves', () => {
    const lib = [ball()];
    const art: AnimLayer = {
      id: 'LB', name: 'Ball', kind: 'normal', visible: true, locked: false,
      keyframes: [
        { at: 0, duration: 1, elements: [{ id: 'i1', kind: 'instance', symbol: 'S1', matrix: [1, 0, 0, 1, 50, 20], alpha: 1, name: 'ball' }], tween: { type: 'classic', ease: 0 } },
        { at: 1, duration: 2, elements: [{ id: 'i1', kind: 'instance', symbol: 'S1', matrix: [1, 0, 0, 1, 150, 20], alpha: 1, name: 'ball' }] },
      ],
    };
    const { out, errs, p } = run(movie({ library: lib, layers: [art], frames: ['trace(ball.x, ball.name, ball is Ball, ball.totalFrames);', 'trace(ball.x); ball.x = 5;', 'trace(ball.x); stop();'] }), 3);
    expect(errs).toEqual([]);
    expect(out).toEqual(['50 ball true 2', '150', '5']);
    expect(p.frame).toBe(2);
  });

  it('makes linked symbols with new, and their timelines play', () => {
    const { out, errs } = run(movie({ library: [ball()], frames: ['var b:Ball = new Ball(); addChild(b); trace(b is MovieClip, b.totalFrames, b.currentFrame);', 'trace(b.currentFrame); stop();'] }), 2);
    expect(errs).toEqual([]);
    expect(out).toEqual(['true 2 1', '2']);
  });

  it('tweens with fl.transitions', () => {
    const { out } = run(movie({
      frames: [`import fl.transitions.*; import fl.transitions.easing.*;
        var s:Sprite = new Sprite(); addChild(s);
        var tw:Tween = new Tween(s, "x", Regular.easeOut, 0, 100, 4, false);
        tw.addEventListener(TweenEvent.MOTION_FINISH, function(e:TweenEvent):void { trace("finished", s.x); });
        stop();`],
    }), 6);
    expect(out).toEqual(['finished 100']);
  });

  it('dispatches mouse events through capture, target and bubble with clicks', () => {
    const { out, p } = run(movie({
      frames: [`var box:Sprite = new Sprite(); box.name = "box"; box.graphics.beginFill(0); box.graphics.drawRect(0, 0, 50, 50); addChild(box); box.x = 100;
        box.buttonMode = true;
        stage.addEventListener(MouseEvent.CLICK, function(e:MouseEvent):void { trace("capture", e.target.name, e.eventPhase); }, true);
        box.addEventListener(MouseEvent.CLICK, function(e:MouseEvent):void { trace("target", e.localX, e.stageX); });
        addEventListener(MouseEvent.CLICK, function(e:MouseEvent):void { trace("bubble", e.currentTarget == root); });
        box.addEventListener(MouseEvent.ROLL_OVER, function(e:MouseEvent):void { trace("over"); });
        stop();`],
    }));
    p.pointer('move', 110, 10);
    p.pointer('down', 110, 10);
    p.pointer('up', 110, 10);
    p.pointer('move', 10, 10);
    p.pointer('down', 10, 10);
    p.pointer('up', 10, 10);
    expect(out).toEqual(['over', 'capture box 1', 'target 10 110', 'bubble true']);
  });

  it('dispatches key events to the stage', () => {
    const { out, p } = run(movie({ frames: ['stage.addEventListener(KeyboardEvent.KEY_DOWN, function(e:KeyboardEvent):void { trace(e.keyCode, e.keyCode == Keyboard.LEFT, String.fromCharCode(e.charCode)); }); stop();'] }));
    p.key('down', { key: 'ArrowLeft', code: 'ArrowLeft', shift: false, ctrl: false, alt: false });
    p.key('down', { key: 'a', code: 'KeyA', shift: false, ctrl: false, alt: false });
    expect(out).toEqual(['37 true \u0000', '65 false a']);
  });

  it('edits input text fields', () => {
    const { out, p } = run(movie({
      frames: [`var tf:TextField = new TextField(); tf.type = TextFieldType.INPUT; tf.maxChars = 4; tf.restrict = "0-9"; addChild(tf); stage.focus = tf;
        tf.addEventListener(Event.CHANGE, function(e:Event):void { trace("now", tf.text); }); stop();`],
    }));
    for (const k of ['1', 'x', '2', 'Backspace', '3', '4', '5', '6']) p.key('down', { key: k, code: k.length === 1 ? `Digit${k}` : k, shift: false, ctrl: false, alt: false });
    expect(out).toEqual(['now 1', 'now 12', 'now 1', 'now 13', 'now 134', 'now 1345']);
  });
});
