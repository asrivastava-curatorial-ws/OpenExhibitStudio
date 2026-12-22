// Arduino C++ for the simulator, step 2: a parser for the C++ that sketches use (functions with
// overloads and default arguments, structs and simple classes with methods and constructors, enums,
// typedefs, arrays, pointers into arrays, references, String, the usual statements and operators)
// and a translator to JavaScript generator functions. The generated code keeps C's integer
// behaviour (16-bit int on AVR boards, unsigned wrap-around, integer division), yields at delays and
// every few thousand steps (so a sketch shares the browser with the simulation), and calls the
// Arduino runtime (pins, Serial, String, Servo, NeoPixel, LCD, TM1637, DHT…) through one object.
import { boardDefines, CppError, preprocess, type Tok } from './lex';

// ---------------------------------------------------------------- types

export type Type =
  | { k: 'void' }
  | { k: 'bool' }
  | { k: 'int'; bits: 8 | 16 | 32 | 64; signed: boolean; char?: boolean }
  | { k: 'float' }
  | { k: 'String' }
  | { k: 'cstr' }
  | { k: 'ptr'; to: Type }
  | { k: 'array'; of: Type; n: number | null }
  | { k: 'struct'; name: string }
  | { k: 'obj'; name: string }
  | { k: 'ref'; to: Type }
  | { k: 'fn'; name: string }
  | { k: 'auto' };

const VOID: Type = { k: 'void' };
const BOOL: Type = { k: 'bool' };
const FLOAT: Type = { k: 'float' };
const STRING: Type = { k: 'String' };
const CSTR: Type = { k: 'cstr' };
const int = (bits: 8 | 16 | 32 | 64, signed = true, char = false): Type => ({ k: 'int', bits, signed, char });
const CHAR = int(8, true, true);

/** Library classes the runtime provides (their constructors and methods). */
export const LIB_CLASSES = new Set(['Servo', 'Adafruit_NeoPixel', 'LiquidCrystal_I2C', 'TM1637Display', 'DHT', 'NewPing', 'HardwareSerial', 'TwoWire']);

interface Param {
  name: string;
  type: Type;
  def?: Expr;
}

type Expr =
  | { e: 'num'; v: number; t: Type; line: number }
  | { e: 'str'; v: string; line: number }
  | { e: 'id'; name: string; line: number }
  | { e: 'bin'; op: string; a: Expr; b: Expr; line: number }
  | { e: 'un'; op: string; a: Expr; line: number }
  | { e: 'post'; op: string; a: Expr; line: number }
  | { e: 'assign'; op: string; a: Expr; b: Expr; line: number }
  | { e: 'cond'; c: Expr; a: Expr; b: Expr; line: number }
  | { e: 'call'; f: Expr; args: Expr[]; line: number; tmpl?: Type[] }
  | { e: 'index'; a: Expr; i: Expr; line: number }
  | { e: 'member'; a: Expr; name: string; arrow: boolean; line: number }
  | { e: 'scope'; cls: string; name: string; line: number }
  | { e: 'cast'; t: Type; a: Expr; line: number }
  | { e: 'sizeof'; t?: Type; a?: Expr; line: number }
  | { e: 'comma'; list: Expr[]; line: number }
  | { e: 'init'; items: Expr[]; line: number }
  | { e: 'this'; line: number };

interface VarDecl {
  name: string;
  type: Type;
  init?: Expr;
  /** Constructor arguments: `Servo s;` (empty) or `Adafruit_NeoPixel strip(8, 6, …);`. */
  ctor?: Expr[];
  isStatic?: boolean;
  isConst?: boolean;
  line: number;
}

interface FuncDecl {
  name: string;
  ret: Type;
  params: Param[];
  body?: Stmt;
  line: number;
  cls?: string;
  ctor?: boolean;
  inits?: [string, Expr[]][];
  /** Mangled JS name. */
  js?: string;
}

interface StructDecl {
  name: string;
  fields: VarDecl[];
  methods: FuncDecl[];
  line: number;
}

type Stmt =
  | { s: 'block'; body: Stmt[]; line: number }
  | { s: 'decl'; vars: VarDecl[]; line: number }
  | { s: 'expr'; e: Expr; line: number }
  | { s: 'if'; c: Expr; t: Stmt; f?: Stmt; line: number }
  | { s: 'while'; c: Expr; b: Stmt; line: number }
  | { s: 'do'; b: Stmt; c: Expr; line: number }
  | { s: 'for'; init?: Stmt; c?: Expr; step?: Expr; b: Stmt; line: number }
  | { s: 'switch'; e: Expr; body: Stmt[]; line: number }
  | { s: 'case'; v: Expr; line: number }
  | { s: 'default'; line: number }
  | { s: 'break'; line: number }
  | { s: 'continue'; line: number }
  | { s: 'return'; e?: Expr; line: number }
  | { s: 'empty'; line: number };

interface Program {
  globals: VarDecl[];
  funcs: FuncDecl[];
  structs: StructDecl[];
  enums: Map<string, number>;
  /** Order of global initialisation (variables) as written. */
  order: VarDecl[];
}

const BASE_TYPES = new Set(['void', 'bool', 'boolean', 'char', 'byte', 'word', 'short', 'int', 'long', 'float', 'double', 'unsigned', 'signed', 'size_t', 'String', 'auto',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'uint_fast8_t', 'uint_least8_t']);
const QUALIFIERS = new Set(['const', 'volatile', 'static', 'inline', 'constexpr', 'extern', 'register', 'PROGMEM', 'unsigned', 'signed', 'mutable', 'virtual', 'explicit', 'friend']);

// ---------------------------------------------------------------- parser

class Parser {
  p = 0;
  typedefs = new Map<string, Type>();
  structs = new Set<string>();
  enums = new Map<string, number>();
  prog: Program = { globals: [], funcs: [], structs: [], enums: this.enums, order: [] };
  constructor(public t: Tok[], public intBits: 16 | 32) {}

  peek(o = 0): Tok {
    return this.t[this.p + o] ?? { k: 'eof', v: '', line: this.t[this.t.length - 1]?.line ?? 1 };
  }
  next(): Tok {
    return this.t[this.p++] ?? { k: 'eof', v: '', line: this.t[this.t.length - 1]?.line ?? 1 };
  }
  is(v: string, o = 0): boolean {
    const t = this.peek(o);
    return (t.k === 'op' || t.k === 'id') && t.v === v;
  }
  eat(v: string): boolean {
    if (this.is(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  want(v: string): Tok {
    const t = this.next();
    if (t.v !== v || (t.k !== 'op' && t.k !== 'id')) throw new CppError(`expected “${v}” but found “${t.v || 'the end'}”`, t.line);
    return t;
  }
  ident(): Tok {
    const t = this.next();
    if (t.k !== 'id') throw new CppError(`expected a name but found “${t.v || 'the end'}”`, t.line);
    return t;
  }

  /** Whether the tokens here start a type (for declarations). */
  startsType(o = 0): boolean {
    const t = this.peek(o);
    if (t.k !== 'id') return false;
    if (QUALIFIERS.has(t.v) || BASE_TYPES.has(t.v) || t.v === 'struct' || t.v === 'class' || t.v === 'enum') return true;
    if (this.typedefs.has(t.v) || this.structs.has(t.v) || LIB_CLASSES.has(t.v) || t.v === 'CRGB') return true;
    return false;
  }

  /** A type: qualifiers, a base type, then pointers and references. */
  type(): { type: Type; isStatic: boolean; isConst: boolean } {
    let isStatic = false, isConst = false;
    let unsigned: boolean | null = null;
    let words: string[] = [];
    let named: Type | null = null;
    for (;;) {
      const t = this.peek();
      if (t.k !== 'id') break;
      if (t.v === 'static') isStatic = true;
      if (t.v === 'const' || t.v === 'constexpr') isConst = true;
      if (t.v === 'unsigned') unsigned = true;
      if (t.v === 'signed') unsigned = false;
      if (QUALIFIERS.has(t.v)) {
        this.p++;
        continue;
      }
      if (named || (words.length && !['short', 'int', 'long', 'char', 'double'].includes(t.v))) break;
      if (t.v === 'struct' || t.v === 'class' || t.v === 'enum') {
        this.p++;
        const n = this.ident().v;
        named = t.v === 'enum' ? int(this.intBits) : { k: 'struct', name: n };
        continue;
      }
      if (BASE_TYPES.has(t.v)) {
        words.push(t.v);
        this.p++;
        continue;
      }
      if (this.typedefs.has(t.v)) {
        named = this.typedefs.get(t.v)!;
        this.p++;
        continue;
      }
      if (this.structs.has(t.v)) {
        named = { k: 'struct', name: t.v };
        this.p++;
        continue;
      }
      if (LIB_CLASSES.has(t.v) || t.v === 'CRGB') {
        named = { k: 'obj', name: t.v };
        this.p++;
        continue;
      }
      break;
    }
    let type: Type;
    if (named) type = named;
    else if (!words.length) type = unsigned !== null ? int(this.intBits, !unsigned) : int(this.intBits);
    else type = this.baseType(words, unsigned);
    // Template arguments on library types are skipped (e.g. std::array<…> is not supported).
    while (this.is('*') || this.is('&') || this.is('const')) {
      const op = this.next().v;
      if (op === 'const') {
        isConst = true;
        continue;
      }
      if (op === '*') type = type.k === 'int' && type.char ? { k: 'ptr', to: type } : { k: 'ptr', to: type };
      else type = { k: 'ref', to: type };
    }
    return { type, isStatic, isConst };
  }

  baseType(words: string[], unsigned: boolean | null): Type {
    const w = words.join(' ');
    const u = unsigned === true;
    const longs = words.filter((x) => x === 'long').length;
    if (w === 'void') return VOID;
    if (w === 'bool' || w === 'boolean') return BOOL;
    if (w === 'float' || w.includes('double')) return FLOAT;
    if (w === 'String') return STRING;
    if (w === 'auto') return { k: 'auto' };
    if (w === 'char') return u ? int(8, false) : CHAR;
    if (w === 'byte' || w === 'uint8_t' || w === 'uint_fast8_t' || w === 'uint_least8_t') return int(8, false);
    if (w === 'int8_t') return int(8, true);
    if (w === 'word' || w === 'uint16_t') return int(16, false);
    if (w === 'int16_t' || words.includes('short')) return words.includes('short') ? int(16, !u) : int(16, true);
    if (w === 'uint32_t' || w === 'size_t') return int(32, false);
    if (w === 'int32_t') return int(32, true);
    if (w === 'uint64_t' || longs >= 2) return int(64, !(u || w === 'uint64_t'));
    if (w === 'int64_t') return int(64, true);
    if (longs === 1) return int(32, !u);
    return int(this.intBits, !u);
  }

  /** Array sizes after a declarator name. */
  arrays(t: Type): Type {
    const dims: (Expr | null)[] = [];
    while (this.eat('[')) {
      if (this.eat(']')) {
        dims.push(null);
        continue;
      }
      dims.push(this.expr());
      this.want(']');
    }
    for (let i = dims.length - 1; i >= 0; i--) t = { k: 'array', of: t, n: dims[i] ? this.constInt(dims[i]!) : null };
    return t;
  }

  constInt(e: Expr): number {
    const v = constEval(e, this.enums);
    if (v === null) throw new CppError('an array size must be a number (or a constant)', e.line);
    return v;
  }

  program(): Program {
    while (this.peek().k !== 'eof') this.topLevel();
    return this.prog;
  }

  topLevel(): void {
    const t = this.peek();
    if (this.eat(';')) return;
    if (t.v === 'using' || t.v === 'template' || t.v === 'namespace') throw new CppError(`“${t.v}” is not supported by the simulator`, t.line);
    if (t.v === 'typedef') {
      this.p++;
      if ((this.is('struct') || this.is('enum')) && (this.is('{', 1) || this.is('{', 2))) {
        const kw = this.next().v;
        const name = this.peek().k === 'id' && !this.is('{') ? this.next().v : `__anon${this.p}`;
        if (kw === 'enum') this.enumBody();
        else this.structBody(name);
        const alias = this.ident().v;
        this.typedefs.set(alias, kw === 'enum' ? int(this.intBits) : { k: 'struct', name });
        this.want(';');
        return;
      }
      const { type } = this.type();
      const alias = this.ident().v;
      this.typedefs.set(alias, this.arrays(type));
      this.want(';');
      return;
    }
    if ((t.v === 'struct' || t.v === 'class') && this.peek(1).k === 'id' && (this.is('{', 2) || this.is(':', 2))) {
      this.p++;
      const name = this.ident().v;
      if (this.eat(':')) throw new CppError('class inheritance is not supported by the simulator', t.line);
      this.structBody(name);
      if (!this.eat(';')) {
        // struct S { … } a, b;
        this.declarators({ k: 'struct', name }, false, false, true);
      }
      return;
    }
    if (t.v === 'enum' && (this.is('{', 1) || this.is('{', 2) || (this.is('class', 1) && this.is('{', 3)))) {
      this.p++;
      this.eat('class');
      if (this.peek().k === 'id') this.typedefs.set(this.next().v, int(this.intBits));
      this.enumBody();
      this.want(';');
      return;
    }
    if (!this.startsType()) throw new CppError(`expected a declaration but found “${t.v}”`, t.line);
    const { type, isStatic, isConst } = this.type();
    // Out-of-class method definition: Type Class::name(…) { … }
    if (this.peek().k === 'id' && this.is('::', 1)) {
      const cls = this.next().v;
      this.p++;
      const name = this.ident().v;
      const f = this.funcRest(name, type, t.line);
      f.cls = cls;
      const st = this.prog.structs.find((s) => s.name === cls);
      if (!st) throw new CppError(`${cls} is not a struct or class here`, t.line);
      const i = st.methods.findIndex((m) => m.name === name && m.params.length === f.params.length && !m.body);
      if (i >= 0) st.methods[i] = f;
      else st.methods.push(f);
      return;
    }
    this.declarators(type, isStatic, isConst, true);
  }

  enumBody(): void {
    this.want('{');
    let v = 0;
    while (!this.eat('}')) {
      const name = this.ident().v;
      if (this.eat('=')) v = this.constInt(this.assignExpr());
      this.enums.set(name, v++);
      if (!this.eat(',')) {
        this.want('}');
        break;
      }
    }
  }

  structBody(name: string): void {
    const line = this.peek().line;
    this.structs.add(name);
    const st: StructDecl = { name, fields: [], methods: [], line };
    this.prog.structs.push(st);
    this.want('{');
    while (!this.eat('}')) {
      if (this.eat(';')) continue;
      if ((this.is('public') || this.is('private') || this.is('protected')) && this.is(':', 1)) {
        this.p += 2;
        continue;
      }
      const l = this.peek().line;
      // Constructor: Name(…) [: inits] { … }
      if (this.is(name) && this.is('(', 1)) {
        this.p++;
        const f = this.funcRest(name, VOID, l, true);
        f.cls = name;
        f.ctor = true;
        st.methods.push(f);
        continue;
      }
      if (this.is('~')) throw new CppError('destructors are not supported by the simulator', l);
      const { type, isStatic, isConst } = this.type();
      const n = this.ident().v;
      if (this.is('(')) {
        const f = this.funcRest(n, type, l);
        f.cls = name;
        st.methods.push(f);
        continue;
      }
      this.p--;
      for (;;) {
        const fname = this.ident().v;
        const ftype = this.arrays(type);
        let init: Expr | undefined;
        if (this.eat('=')) init = this.initializer();
        else if (this.is('{')) init = this.initializer();
        st.fields.push({ name: fname, type: ftype, init, isStatic, isConst, line: l });
        if (!this.eat(',')) break;
      }
      this.want(';');
    }
  }

  /** After a name: parameters and a body (or `;` for a prototype). */
  funcRest(name: string, ret: Type, line: number, ctor = false): FuncDecl {
    this.want('(');
    const params: Param[] = [];
    if (!(this.is('void') && this.is(')', 1))) {
      while (!this.is(')')) {
        if (this.eat('...')) continue;
        const { type } = this.type();
        let pname = '';
        if (this.peek().k === 'id') pname = this.next().v;
        let ptype = this.arrays(type);
        if (ptype.k === 'array') ptype = { k: 'ptr', to: ptype.of };
        const p: Param = { name: pname, type: ptype };
        if (this.eat('=')) p.def = this.assignExpr();
        params.push(p);
        if (!this.eat(',')) break;
      }
    } else this.p++;
    this.want(')');
    while (this.is('const') || this.is('override') || this.is('noexcept')) this.p++;
    const f: FuncDecl = { name, ret, params, line };
    if (ctor && this.eat(':')) {
      f.inits = [];
      do {
        const field = this.ident().v;
        const open = this.next();
        const close = open.v === '{' ? '}' : ')';
        const args: Expr[] = [];
        while (!this.is(close)) {
          args.push(this.assignExpr());
          if (!this.eat(',')) break;
        }
        this.want(close);
        f.inits.push([field, args]);
      } while (this.eat(','));
    }
    if (this.eat(';')) return f;
    f.body = this.block();
    return f;
  }

  /** Declarators after a type at the top level or in a block. */
  declarators(type: Type, isStatic: boolean, isConst: boolean, top: boolean, into?: VarDecl[]): void {
    for (;;) {
      let t = type;
      while (this.is('*') || this.is('&')) t = this.next().v === '*' ? { k: 'ptr', to: t } : { k: 'ref', to: t };
      const nameTok = this.ident();
      if (top && this.is('(') && this.looksLikeParams()) {
        const f = this.funcRest(nameTok.v, t, nameTok.line);
        const prev = this.prog.funcs.findIndex((g) => g.name === f.name && g.params.length === f.params.length && !g.body);
        if (prev >= 0 && f.body) this.prog.funcs[prev] = f;
        else if (!this.prog.funcs.some((g) => g.name === f.name && g.params.length === f.params.length && sameParams(g, f) && g.body && !f.body)) this.prog.funcs.push(f);
        return;
      }
      const vt = this.arrays(t);
      const d: VarDecl = { name: nameTok.v, type: vt, isStatic, isConst, line: nameTok.line };
      if (this.eat('=')) d.init = this.initializer();
      else if (this.is('(')) {
        this.p++;
        d.ctor = [];
        while (!this.is(')')) {
          d.ctor.push(this.assignExpr());
          if (!this.eat(',')) break;
        }
        this.want(')');
      } else if (this.is('{')) d.init = this.initializer();
      if (top) {
        this.prog.globals.push(d);
        this.prog.order.push(d);
      } else into!.push(d);
      if (this.eat(',')) continue;
      this.want(';');
      return;
    }
  }

  looksLikeParams(): boolean {
    // `name(` starts a function when what follows is `)`, `void)` or a type.
    const a = this.peek(1);
    if (a.v === ')') return true;
    return this.startsType(1);
  }

  initializer(): Expr {
    if (this.is('{')) {
      const line = this.next().line;
      const items: Expr[] = [];
      while (!this.is('}')) {
        if (this.is('.') && this.peek(1).k === 'id' && this.is('=', 2)) this.p += 3; // designated: .x = 1
        items.push(this.initializer());
        if (!this.eat(',')) break;
      }
      this.want('}');
      return { e: 'init', items, line };
    }
    return this.assignExpr();
  }

  // ------------------------------------------------------------ statements

  block(): Stmt {
    const line = this.want('{').line;
    const body: Stmt[] = [];
    while (!this.eat('}')) {
      if (this.peek().k === 'eof') throw new CppError('a { has no matching }', line);
      body.push(this.stmt());
    }
    return { s: 'block', body, line };
  }

  stmt(): Stmt {
    const t = this.peek();
    const line = t.line;
    if (t.k === 'op' && t.v === '{') return this.block();
    if (t.k === 'op' && t.v === ';') {
      this.p++;
      return { s: 'empty', line };
    }
    if (t.k === 'id') {
      switch (t.v) {
        case 'if': {
          this.p++;
          this.want('(');
          const c = this.condition();
          this.want(')');
          const th = this.stmt();
          const f = this.eat('else') ? this.stmt() : undefined;
          return { s: 'if', c, t: th, f, line };
        }
        case 'while': {
          this.p++;
          this.want('(');
          const c = this.condition();
          this.want(')');
          return { s: 'while', c, b: this.stmt(), line };
        }
        case 'do': {
          this.p++;
          const b = this.stmt();
          this.want('while');
          this.want('(');
          const c = this.expr();
          this.want(')');
          this.want(';');
          return { s: 'do', b, c, line };
        }
        case 'for': {
          this.p++;
          this.want('(');
          let init: Stmt | undefined;
          if (!this.eat(';')) {
            if (this.startsType()) init = this.declStmt();
            else {
              init = { s: 'expr', e: this.expr(), line };
              this.want(';');
            }
          }
          if (init?.s === 'decl' && this.is(':')) throw new CppError('range-based for loops are not supported by the simulator', line);
          const c = this.is(';') ? undefined : this.expr();
          this.want(';');
          const step = this.is(')') ? undefined : this.expr();
          this.want(')');
          return { s: 'for', init, c, step, b: this.stmt(), line };
        }
        case 'switch': {
          this.p++;
          this.want('(');
          const e = this.expr();
          this.want(')');
          const b = this.stmt();
          return { s: 'switch', e, body: b.s === 'block' ? b.body : [b], line };
        }
        case 'case': {
          this.p++;
          const v = this.condExpr();
          this.want(':');
          return { s: 'case', v, line };
        }
        case 'default':
          this.p++;
          this.want(':');
          return { s: 'default', line };
        case 'break':
          this.p++;
          this.want(';');
          return { s: 'break', line };
        case 'continue':
          this.p++;
          this.want(';');
          return { s: 'continue', line };
        case 'return': {
          this.p++;
          const e = this.is(';') ? undefined : this.expr();
          this.want(';');
          return { s: 'return', e, line };
        }
        case 'goto':
          throw new CppError('goto is not supported by the simulator', line);
      }
      if (this.peek(1).v === ':' && this.peek(1).k === 'op' && !this.startsType()) throw new CppError('labels (for goto) are not supported by the simulator', line);
      if (this.startsType() && !(this.peek(1).k === 'op' && ['(', '::', '.'].includes(this.peek(1).v) && !LIB_CLASSES.has(t.v) && !this.structs.has(t.v))) return this.declStmt();
    }
    const e = this.expr();
    this.want(';');
    return { s: 'expr', e, line };
  }

  condition(): Expr {
    // if (int x = …) is rare; only expressions.
    return this.expr();
  }

  declStmt(): Stmt {
    const line = this.peek().line;
    const { type, isStatic, isConst } = this.type();
    const vars: VarDecl[] = [];
    this.declarators(type, isStatic, isConst, false, vars);
    return { s: 'decl', vars, line };
  }

  // ------------------------------------------------------------ expressions

  expr(): Expr {
    const first = this.assignExpr();
    if (!this.is(',')) return first;
    const list = [first];
    while (this.eat(',')) list.push(this.assignExpr());
    return { e: 'comma', list, line: first.line };
  }

  assignExpr(): Expr {
    const a = this.condExpr();
    const t = this.peek();
    if (t.k === 'op' && ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(t.v)) {
      this.p++;
      const b = this.is('{') ? this.initializer() : this.assignExpr();
      return { e: 'assign', op: t.v, a, b, line: t.line };
    }
    return a;
  }

  condExpr(): Expr {
    const c = this.binExpr(0);
    if (this.is('?')) {
      const line = this.next().line;
      const a = this.expr();
      this.want(':');
      const b = this.assignExpr();
      return { e: 'cond', c, a, b, line };
    }
    return c;
  }

  binExpr(min: number): Expr {
    const PREC: Record<string, number> = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      const pr = t.k === 'op' ? PREC[t.v] : t.k === 'id' && (t.v === 'and' || t.v === 'or') ? (t.v === 'and' ? 2 : 1) : undefined;
      if (pr === undefined || pr < min) return a;
      this.p++;
      const b = this.binExpr(pr + 1);
      a = { e: 'bin', op: t.v === 'and' ? '&&' : t.v === 'or' ? '||' : t.v, a, b, line: t.line };
    }
  }

  unary(): Expr {
    const t = this.peek();
    if (t.k === 'op' && ['-', '+', '!', '~', '*', '&', '++', '--'].includes(t.v)) {
      this.p++;
      return { e: 'un', op: t.v, a: this.unary(), line: t.line };
    }
    if (t.k === 'id' && t.v === 'not') {
      this.p++;
      return { e: 'un', op: '!', a: this.unary(), line: t.line };
    }
    if (t.k === 'id' && t.v === 'sizeof') {
      this.p++;
      if (this.is('(') && this.startsType(1)) {
        this.p++;
        const ty = this.arrays(this.type().type);
        this.want(')');
        return { e: 'sizeof', t: ty, line: t.line };
      }
      return { e: 'sizeof', a: this.unary(), line: t.line };
    }
    // C-style cast: (type) expr
    if (t.k === 'op' && t.v === '(' && this.startsType(1) && !(this.structs.has(this.peek(1).v) && this.is('(', 2))) {
      const save = this.p;
      this.p++;
      const ty = this.type().type;
      if (this.eat(')') && !this.is(';') && !this.is(')')) return { e: 'cast', t: ty, a: this.unary(), line: t.line };
      this.p = save;
    }
    if (t.k === 'id' && ['static_cast', 'reinterpret_cast', 'const_cast'].includes(t.v)) {
      this.p++;
      this.want('<');
      const ty = this.type().type;
      this.want('>');
      this.want('(');
      const a = this.expr();
      this.want(')');
      return this.postfix({ e: 'cast', t: ty, a, line: t.line });
    }
    return this.postfix(this.primary());
  }

  primary(): Expr {
    const t = this.next();
    const line = t.line;
    if (t.k === 'num') {
      const s = t.suffix ?? '';
      const big = !t.float && Math.abs(t.n!) > (this.intBits === 16 ? 32767 : 2147483647);
      const ty: Type = t.float ? FLOAT : s.includes('l') || big ? int(s.includes('ll') ? 64 : 32, !s.includes('u') && !(big && t.n! > 2147483647)) : s.includes('u') ? int(this.intBits, false) : int(this.intBits);
      return { e: 'num', v: t.n!, t: ty, line };
    }
    if (t.k === 'chr') return { e: 'num', v: t.n!, t: CHAR, line };
    if (t.k === 'str') {
      let v = t.v;
      while (this.peek().k === 'str') v += this.next().v;
      return { e: 'str', v, line };
    }
    if (t.k === 'op' && t.v === '(') {
      const e = this.expr();
      this.want(')');
      return e;
    }
    if (t.k === 'op' && t.v === '{') {
      this.p--;
      return this.initializer();
    }
    if (t.k === 'id') {
      if (t.v === 'true') return { e: 'num', v: 1, t: BOOL, line };
      if (t.v === 'false') return { e: 'num', v: 0, t: BOOL, line };
      if (t.v === 'nullptr' || t.v === 'NULL') return { e: 'num', v: 0, t: { k: 'ptr', to: VOID }, line };
      if (t.v === 'this') return { e: 'this', line };
      if (t.v === 'F' && this.is('(')) {
        // F("text") keeps text in flash on AVR: just the text here.
        this.p++;
        const e = this.expr();
        this.want(')');
        return e;
      }
      // Functional casts: int(x), float(x), uint8_t(x)…
      if (BASE_TYPES.has(t.v) && t.v !== 'String' && this.is('(')) {
        this.p--;
        const ty = this.baseType([this.next().v], null);
        this.want('(');
        const a = this.expr();
        this.want(')');
        return { e: 'cast', t: ty, a, line };
      }
      if (this.is('::')) {
        this.p++;
        const name = this.ident().v;
        return { e: 'scope', cls: t.v, name, line };
      }
      // A template call on a known function: FastLED.addLeds<…>( … ) is not supported; name<T>(…) for casts.
      return { e: 'id', name: t.v, line };
    }
    throw new CppError(`unexpected “${t.v || 'end of the sketch'}”`, line);
  }

  postfix(a: Expr): Expr {
    for (;;) {
      const t = this.peek();
      if (t.k !== 'op') return a;
      if (t.v === '(') {
        this.p++;
        const args: Expr[] = [];
        while (!this.is(')')) {
          args.push(this.is('{') ? this.initializer() : this.assignExpr());
          if (!this.eat(',')) break;
        }
        this.want(')');
        a = { e: 'call', f: a, args, line: t.line };
        continue;
      }
      if (t.v === '[') {
        this.p++;
        const i = this.expr();
        this.want(']');
        a = { e: 'index', a, i, line: t.line };
        continue;
      }
      if (t.v === '.' || t.v === '->') {
        this.p++;
        a = { e: 'member', a, name: this.ident().v, arrow: t.v === '->', line: t.line };
        continue;
      }
      if (t.v === '++' || t.v === '--') {
        this.p++;
        a = { e: 'post', op: t.v, a, line: t.line };
        continue;
      }
      return a;
    }
  }
}

function sameParams(a: FuncDecl, b: FuncDecl): boolean {
  return a.params.every((p, i) => typeKey(p.type) === typeKey(b.params[i].type));
}

/** Constant folding for array sizes, enum values and case labels. */
export function constEval(e: Expr, enums: Map<string, number>, consts?: Map<string, number>): number | null {
  switch (e.e) {
    case 'num':
      return e.v;
    case 'id':
      return enums.get(e.name) ?? consts?.get(e.name) ?? null;
    case 'un': {
      const a = constEval(e.a, enums, consts);
      if (a === null) return null;
      return e.op === '-' ? -a : e.op === '+' ? a : e.op === '~' ? ~a : e.op === '!' ? (a ? 0 : 1) : null;
    }
    case 'cast':
      return constEval(e.a, enums, consts);
    case 'bin': {
      const a = constEval(e.a, enums, consts), b = constEval(e.b, enums, consts);
      if (a === null || b === null) return null;
      switch (e.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return b ? Math.trunc(a / b) : null;
        case '%': return b ? a % b : null;
        case '<<': return a << b;
        case '>>': return a >> b;
        case '&': return a & b;
        case '|': return a | b;
        case '^': return a ^ b;
      }
      return null;
    }
  }
  return null;
}

export function typeKey(t: Type): string {
  switch (t.k) {
    case 'int':
      return t.char ? 'c' : `i${t.bits}${t.signed ? '' : 'u'}`;
    case 'ptr':
      return `p${typeKey(t.to)}`;
    case 'ref':
      return `r${typeKey(t.to)}`;
    case 'array':
      return `a${typeKey(t.of)}`;
    case 'struct':
    case 'obj':
      return `s${t.name}`;
    default:
      return t.k;
  }
}

// ---------------------------------------------------------------- the translator

const RESERVED_JS = new Set(['arguments', 'eval', 'Function', 'window', 'self', 'globalThis', 'constructor', 'prototype', '__proto__']);

interface Var {
  type: Type;
  js: string;
  /** A reference parameter to a scalar: read with .get(), written with .set(). */
  ref?: boolean;
  isConst?: boolean;
  constValue?: number;
}

interface FuncInfo {
  decl: FuncDecl;
  js: string;
}

class Scope {
  vars = new Map<string, Var>();
  constructor(public parent: Scope | null) {}
  find(n: string): Var | undefined {
    return this.vars.get(n) ?? this.parent?.find(n);
  }
}

export interface Compiled {
  js: string;
  /** Names the runtime should know about (library objects, used features). */
  uses: Set<string>;
  /** The sketch line of each line of `js` (for runtime errors). */
  lineMap: number[];
}

const isIntT = (t: Type): t is Extract<Type, { k: 'int' }> => t.k === 'int';
const isNum = (t: Type) => t.k === 'int' || t.k === 'float' || t.k === 'bool';
const deref = (t: Type): Type => (t.k === 'ref' ? t.to : t);

/** The Arduino functions and their result types (the runtime implements them). */
const CORE: Record<string, Type> = {
  millis: int(32, false), micros: int(32, false), digitalRead: int(16), analogRead: int(16), pulseIn: int(32, false), pulseInLong: int(32, false),
  map: int(32), random: int(32), constrain: FLOAT, min: FLOAT, max: FLOAT, abs: FLOAT, sq: FLOAT, sqrt: FLOAT, pow: FLOAT, sin: FLOAT, cos: FLOAT, tan: FLOAT, asin: FLOAT, acos: FLOAT,
  atan: FLOAT, atan2: FLOAT, exp: FLOAT, log: FLOAT, log10: FLOAT, floor: FLOAT, ceil: FLOAT, round: FLOAT, fabs: FLOAT, fmod: FLOAT, fmin: FLOAT, fmax: FLOAT, isnan: BOOL, isinf: BOOL, trunc: FLOAT, lround: int(32), radians: FLOAT, degrees: FLOAT,
  bitRead: int(16), bit: int(32, false), lowByte: int(8, false), highByte: int(8, false), digitalPinToInterrupt: int(16), word: int(16, false),
  strlen: int(32, false), strcmp: int(16), strncmp: int(16), atoi: int(16), atol: int(32), atof: FLOAT, strcpy: { k: 'ptr', to: CHAR }, strcat: { k: 'ptr', to: CHAR }, strncpy: { k: 'ptr', to: CHAR },
  sprintf: int(16), snprintf: int(16), itoa: { k: 'ptr', to: CHAR }, dtostrf: { k: 'ptr', to: CHAR }, strchr: { k: 'ptr', to: CHAR }, strstr: { k: 'ptr', to: CHAR }, isDigit: BOOL, isAlpha: BOOL, isSpace: BOOL, toupper: int(16), tolower: int(16),
  pgm_read_byte: int(8, false), pgm_read_word: int(16, false), pgm_read_dword: int(32, false), pgm_read_float: FLOAT, ledcRead: int(32, false), touchRead: int(16), analogReadMilliVolts: int(32, false), esp_random: int(32, false),
};

const VOID_CORE = new Set(['pinMode', 'digitalWrite', 'analogWrite', 'delay', 'delayMicroseconds', 'tone', 'noTone', 'randomSeed', 'bitSet', 'bitClear', 'bitWrite', 'attachInterrupt', 'detachInterrupt', 'interrupts', 'noInterrupts', 'yield',
  'analogReadResolution', 'analogWriteResolution', 'analogReference', 'shiftOut', 'ledcSetup', 'ledcAttachPin', 'ledcAttach', 'ledcWrite', 'ledcWriteTone', 'ledcDetachPin', 'ledcAttachChannel', 'analogSetAttenuation', 'memset', 'memcpy', 'cli', 'sei', 'wdt_reset', 'wdt_enable', 'wdt_disable']);

/** Runtime functions that may wait (generators: called with yield*). */
const WAITS = new Set(['delay', 'delayMicroseconds', 'pulseIn', 'pulseInLong', 'yield']);

const CONSTS: Record<string, [number, Type]> = {
  HIGH: [1, int(16)], LOW: [0, int(16)], INPUT: [0, int(16)], OUTPUT: [1, int(16)], INPUT_PULLUP: [2, int(16)], INPUT_PULLDOWN: [3, int(16)], LED_BUILTIN: [-1, int(16)],
  CHANGE: [1, int(16)], FALLING: [2, int(16)], RISING: [3, int(16)], DEC: [10, int(16)], HEX: [16, int(16)], OCT: [8, int(16)], BIN: [2, int(16)],
  PI: [Math.PI, FLOAT], HALF_PI: [Math.PI / 2, FLOAT], TWO_PI: [Math.PI * 2, FLOAT], DEG_TO_RAD: [Math.PI / 180, FLOAT], RAD_TO_DEG: [180 / Math.PI, FLOAT], EULER: [Math.E, FLOAT],
  M_PI: [Math.PI, FLOAT], LSBFIRST: [0, int(16)], MSBFIRST: [1, int(16)],
  NEO_GRB: [0x52, int(16)], NEO_RGB: [0x06, int(16)], NEO_GRBW: [0xd2, int(16)], NEO_RGBW: [0x1b, int(16)], NEO_KHZ800: [0, int(16)], NEO_KHZ400: [0x100, int(16)],
  DHT11: [11, int(16)], DHT22: [22, int(16)], DHT21: [21, int(16)], AM2301: [21, int(16)],
  SEG_A: [1, int(8, false)], SEG_B: [2, int(8, false)], SEG_C: [4, int(8, false)], SEG_D: [8, int(8, false)], SEG_E: [16, int(8, false)], SEG_F: [32, int(8, false)], SEG_G: [64, int(8, false)], SEG_DP: [128, int(8, false)],
  ADC_11db: [3, int(16)], ADC_0db: [0, int(16)], ADC_6db: [2, int(16)], ADC_2_5db: [1, int(16)],
};

export interface Target {
  board: string;
  /** Pin names in code (A0, D5 on ESP8266, LED_BUILTIN) and their numbers. */
  pinNames: Record<string, number>;
}

class Emitter {
  out: string[] = [];
  funcs = new Map<string, FuncInfo[]>();
  structs = new Map<string, StructDecl>();
  methods = new Map<string, FuncInfo[]>();
  globals = new Scope(null);
  uses = new Set<string>();
  tmp = 0;
  intBits: 16 | 32;
  ind = '';
  fn: FuncDecl | null = null;
  cls: StructDecl | null = null;
  statics: string[] = [];
  /** While flattening a function: declared variables, declared at its top instead. */
  hoist: string[] | null = null;
  constructor(public prog: Program, public target: Target) {
    this.intBits = ['uno', 'nano', 'mega'].includes(target.board) ? 16 : 32;
  }

  /** The sketch line being translated (kept on each output line for error messages). */
  cur = 0;
  line(s: string) {
    this.out.push(this.ind + s + (this.cur ? ` //@${this.cur}` : ''));
  }

  jsName(n: string): string {
    return `v_${n}`;
  }

  // ------------------------------------------------------------ program

  run(): string {
    const p = this.prog;
    for (const s of p.structs) this.structs.set(s.name, s);
    // Functions by name, with mangled JS names for overloads.
    for (const f of p.funcs) {
      const list = this.funcs.get(f.name) ?? [];
      const info: FuncInfo = { decl: f, js: `f_${f.name}_${list.length}` };
      f.js = info.js;
      list.push(info);
      this.funcs.set(f.name, list);
    }
    for (const s of p.structs) {
      for (const m of s.methods) {
        const key = `${s.name}::${m.name}`;
        const list = this.methods.get(key) ?? [];
        const info: FuncInfo = { decl: m, js: m.ctor ? `ctor_${list.length}` : `m_${m.name}_${list.length}` };
        m.js = info.js;
        list.push(info);
        this.methods.set(key, list);
      }
    }
    for (const [name, v] of p.enums) this.globals.vars.set(name, { type: int(this.intBits), js: String(v), isConst: true, constValue: v });
    for (const g of p.globals) {
      const v: Var = { type: g.type, js: this.jsName(g.name), isConst: g.isConst };
      if (g.isConst && g.init && isNum(g.type)) {
        const c = constEval(g.init as Expr, p.enums, this.constMap());
        if (c !== null) v.constValue = c;
      }
      this.globals.vars.set(g.name, v);
    }
    this.line('"use strict";');
    for (const s of p.structs) this.struct(s);
    for (const g of p.globals) this.line(`let ${this.jsName(g.name)} = ${this.zero(g.type)};`);
    const bodies: string[] = [];
    const saved = this.out;
    for (const list of this.funcs.values()) {
      for (const f of list) {
        if (!f.decl.body) continue;
        this.out = [];
        this.func(f.decl, f.js);
        bodies.push(...this.out);
      }
    }
    this.out = saved;
    this.out.push(...this.statics.map((s) => s));
    this.out.push(...bodies);
    // Global initialisation, in the order written.
    this.line('function* __init() {');
    this.ind = '  ';
    this.fn = { name: '__init', ret: VOID, params: [], line: 0 };
    const scope = new Scope(this.globals);
    for (const g of p.order) this.initVar(g, this.jsName(g.name), scope);
    this.ind = '';
    this.line('}');
    const entry = (n: string) => this.funcs.get(n)?.find((f) => f.decl.params.length === 0 && f.decl.body)?.js ?? 'null';
    this.line(`return { init: __init, setup: ${entry('setup')}, loop: ${entry('loop')} };`);
    return this.out.join('\n');
  }

  constMap(): Map<string, number> {
    const m = new Map<string, number>();
    for (const [k, v] of this.globals.vars) if (v.constValue !== undefined) m.set(k, v.constValue);
    return m;
  }

  struct(s: StructDecl) {
    this.line(`class S_${s.name} {`);
    this.ind = '  ';
    this.line('constructor() {');
    for (const f of s.fields) if (!f.isStatic) this.line(`  this._${f.name} = ${this.zero(f.type)};`);
    this.line('}');
    this.line(`clone() { const o = new S_${s.name}(); ${s.fields.filter((f) => !f.isStatic).map((f) => `o._${f.name} = ${this.copyOf(`this._${f.name}`, f.type)};`).join(' ')} return o; }`);
    const saved = this.out;
    for (const m of s.methods) {
      if (!m.body) continue;
      this.out = [];
      this.cls = s;
      this.func(m, m.js!, true);
      this.cls = null;
      saved.push(...this.out.map((l) => '  ' + l));
    }
    this.out = saved;
    this.ind = '';
    this.line('}');
  }

  /** A JS expression for the default value of a type. */
  zero(t: Type): string {
    switch (t.k) {
      case 'String':
        return '""';
      case 'cstr':
        return '""';
      case 'ptr':
        return 'null';
      case 'array':
        if (t.n === null) return '[]';
        return `R.arr(${t.n}, () => ${this.zero(t.of)})`;
      case 'struct':
        return this.structs.has(t.name) ? `new S_${t.name}()` : 'null';
      case 'obj':
        return 'null';
      default:
        return '0';
    }
  }

  copyOf(js: string, t: Type): string {
    if (t.k === 'struct') return `${js}.clone()`;
    if (t.k === 'array') return `R.copy(${js})`;
    return js;
  }

  func(f: FuncDecl, js: string, method = false) {
    this.fn = f;
    this.cur = f.line;
    const scope = new Scope(this.globals);
    if (this.cls) for (const fl of this.cls.fields) scope.vars.set(fl.name, { type: fl.type, js: `this._${fl.name}` });
    const params = f.params.map((p, i) => {
      const n = p.name || `_p${i}`;
      const isScalarRef = p.type.k === 'ref' && p.type.to.k !== 'struct' && p.type.to.k !== 'obj' && p.type.to.k !== 'array';
      const v: Var = { type: p.type.k === 'ref' ? p.type.to : p.type, js: `a_${n}`, ref: isScalarRef };
      scope.vars.set(n, v);
      return `a_${n}`;
    });
    this.line(`${method ? '' : 'function'}* ${js}(${params.join(', ')}) {`);
    const prev = this.ind;
    this.ind = prev + '  ';
    this.line('let __t, __u;');
    if (f.ctor && f.inits) {
      for (const [field, args] of f.inits) {
        const fl = this.cls!.fields.find((x) => x.name === field);
        if (!fl) throw new CppError(`${this.cls!.name} has no field ${field}`, f.line);
        if (fl.type.k === 'obj') this.line(`this._${field} = ${this.newObj(fl.type.name, args, scope)};`);
        else this.line(`this._${field} = ${this.convert(this.expr(args[0], scope), this.typeOf(args[0], scope), fl.type)};`);
      }
    }
    this.line('if (--R.b < 0) yield 0;');
    if (!this.cls && f.name === 'dhtValue' && f.params.length === 2 && f.params[0].type.k === 'ref') {
      // Studio's generated DHT reader times the sensor's pulses: the simulator reads the sensor directly.
      this.line(`return R.dhtValue(a_${f.params[0].name}._pin, a_${f.params[1].name});`);
    } else if (needsFlat(f.body!)) this.flatBody(f.body!, scope);
    else this.block(f.body!, scope, true);
    this.ind = prev;
    this.line('}');
    this.fn = null;
  }

  /** A function whose switch has case labels inside loops (resumable scripts): emitted as numbered
   *  steps in a dispatch loop, so that a case can be jumped to wherever it is. */
  flatBody(body: Stmt, scope: Scope) {
    type Op = { k: 'js'; s: string } | { k: 'label'; n: number } | { k: 'goto'; n: number } | { k: 'ifnot'; c: string; n: number } | { k: 'switch'; e: string; cases: [number, number][]; def: number };
    const ops: Op[] = [];
    let next = 1;
    const label = () => next++;
    const hoisted: string[] = [];
    const targets: { brk: number; cont?: number }[] = [];
    const caseMaps: Map<Stmt, number>[] = [];
    const leaf = (st: Stmt, sc: Scope) => {
      const saved = this.out, ind = this.ind;
      this.out = [];
      this.ind = '';
      this.hoist = hoisted;
      this.stmt(st, sc);
      const lines = this.out;
      this.out = saved;
      this.ind = ind;
      this.hoist = null;
      for (const l of lines) ops.push({ k: 'js', s: l });
    };
    const budget = () => ops.push({ k: 'js', s: 'if (--R.b < 0) yield 0;' });
    const walk = (st: Stmt, sc: Scope): void => {
      this.cur = st.line;
      switch (st.s) {
        case 'block': {
          const inner = new Scope(sc);
          for (const x of st.body) walk(x, inner);
          return;
        }
        case 'decl':
        case 'expr':
        case 'return':
        case 'empty':
          leaf(st, sc);
          return;
        case 'if': {
          const le = label(), lend = label();
          ops.push({ k: 'ifnot', c: this.cond(st.c, sc), n: le });
          walk(st.t, new Scope(sc));
          ops.push({ k: 'goto', n: lend });
          ops.push({ k: 'label', n: le });
          if (st.f) walk(st.f, new Scope(sc));
          ops.push({ k: 'label', n: lend });
          return;
        }
        case 'while': {
          const lt = label(), le = label();
          ops.push({ k: 'label', n: lt });
          ops.push({ k: 'ifnot', c: this.cond(st.c, sc), n: le });
          targets.push({ brk: le, cont: lt });
          walk(st.b, new Scope(sc));
          targets.pop();
          budget();
          ops.push({ k: 'goto', n: lt });
          ops.push({ k: 'label', n: le });
          return;
        }
        case 'do': {
          const lt = label(), lc = label(), le = label();
          ops.push({ k: 'label', n: lt });
          targets.push({ brk: le, cont: lc });
          walk(st.b, new Scope(sc));
          targets.pop();
          ops.push({ k: 'label', n: lc });
          const c = this.cond(st.c, sc);
          if (c !== '0') {
            budget();
            ops.push({ k: 'ifnot', c, n: le });
            ops.push({ k: 'goto', n: lt });
          }
          ops.push({ k: 'label', n: le });
          return;
        }
        case 'for': {
          const inner = new Scope(sc);
          if (st.init) walk(st.init, inner);
          const lt = label(), ls = label(), le = label();
          ops.push({ k: 'label', n: lt });
          if (st.c) ops.push({ k: 'ifnot', c: this.cond(st.c, inner), n: le });
          targets.push({ brk: le, cont: ls });
          walk(st.b, new Scope(inner));
          targets.pop();
          ops.push({ k: 'label', n: ls });
          if (st.step) ops.push({ k: 'js', s: `${this.expr(st.step, inner, true)};` });
          budget();
          ops.push({ k: 'goto', n: lt });
          ops.push({ k: 'label', n: le });
          return;
        }
        case 'switch': {
          const le = label();
          const map = new Map<Stmt, number>();
          const cases: [number, number][] = [];
          let def = le;
          const collect = (list: Stmt[]) => {
            for (const x of list) {
              if (x.s === 'case' || x.s === 'default') {
                const l = label();
                map.set(x, l);
                if (x.s === 'default') def = l;
                else {
                  const v = constEval(x.v, this.prog.enums, this.constMap());
                  if (v === null) throw new CppError('a case needs a constant value', x.line);
                  cases.push([v, l]);
                }
              } else if (x.s === 'block') collect(x.body);
              else if (x.s === 'if') collect([x.t, ...(x.f ? [x.f] : [])]);
              else if (x.s === 'while' || x.s === 'do' || x.s === 'for') collect([x.b]);
            }
          };
          collect(st.body);
          ops.push({ k: 'switch', e: this.expr(st.e, sc), cases, def });
          caseMaps.push(map);
          targets.push({ brk: le });
          const inner = new Scope(sc);
          for (const x of st.body) walk(x, inner);
          targets.pop();
          caseMaps.pop();
          ops.push({ k: 'label', n: le });
          return;
        }
        case 'case':
        case 'default': {
          const l = caseMaps[caseMaps.length - 1]?.get(st);
          if (l === undefined) throw new CppError('case outside a switch', st.line);
          ops.push({ k: 'label', n: l });
          return;
        }
        case 'break': {
          const t = targets[targets.length - 1];
          if (!t) throw new CppError('break outside a loop or switch', st.line);
          ops.push({ k: 'goto', n: t.brk });
          return;
        }
        case 'continue': {
          const t = [...targets].reverse().find((x) => x.cont !== undefined);
          if (!t) throw new CppError('continue outside a loop', st.line);
          ops.push({ k: 'goto', n: t.cont! });
          return;
        }
      }
    };
    walk(body, scope);
    this.line(`let __s = 0;${hoisted.length ? ` let ${hoisted.join(', ')};` : ''}`);
    this.line('__d: for (;;) {');
    this.line('  switch (__s) {');
    this.line('    case 0:');
    for (const op of ops) {
      if (op.k === 'js') this.out.push(`${this.ind}      ${op.s}`);
      else if (op.k === 'label') this.line(`    case ${op.n}:`);
      else if (op.k === 'goto') this.line(`      __s = ${op.n}; continue __d;`);
      else if (op.k === 'ifnot') this.line(`      if (!(${op.c})) { __s = ${op.n}; continue __d; }`);
      else this.line(`      switch (${op.e}) { ${op.cases.map(([v, l]) => `case ${v}: __s = ${l}; continue __d;`).join(' ')} default: __s = ${op.def}; continue __d; }`);
    }
    this.line('  }');
    this.line('  return;');
    this.line('}');
  }

  // ------------------------------------------------------------ statements

  block(b: Stmt, parent: Scope, flat = false) {
    if (b.s !== 'block') {
      this.stmt(b, parent);
      return;
    }
    const scope = flat ? parent : new Scope(parent);
    if (!flat) this.line('{');
    const prev = this.ind;
    if (!flat) this.ind += '  ';
    for (const s of b.body) this.stmt(s, scope);
    this.ind = prev;
    if (!flat) this.line('}');
  }

  stmt(s: Stmt, scope: Scope) {
    this.cur = s.line;
    switch (s.s) {
      case 'block':
        this.block(s, scope);
        return;
      case 'empty':
        return;
      case 'decl':
        for (const v of s.vars) {
          if (v.isStatic) {
            // A static local keeps its value between calls: it lives outside the function.
            const js = `st_${this.fn?.name ?? 'g'}_${v.name}_${this.tmp++}`;
            scope.vars.set(v.name, { type: v.type, js });
            this.statics.push(`let ${js} = ${this.zero(v.type)}; let ${js}_i = false;`);
            this.line(`if (!${js}_i) { ${js}_i = true;`);
            const prev = this.ind;
            this.ind += '  ';
            this.initVar(v, js, scope, true);
            this.ind = prev;
            this.line('}');
            continue;
          }
          const js = `${this.jsName(v.name)}_${this.tmp++}`;
          const t = v.type.k === 'auto' ? (v.init ? this.typeOf(v.init, scope) : int(this.intBits)) : v.type;
          const isScalarRef = t.k === 'ref' && t.to.k !== 'struct' && t.to.k !== 'obj' && t.to.k !== 'array';
          if (t.k === 'ref') {
            // A local reference: an alias of what it refers to.
            if (!v.init) throw new CppError(`${v.name}: a reference needs something to refer to`, v.line);
            scope.vars.set(v.name, { type: t.to, js, ref: isScalarRef });
            if (this.hoist) this.hoist.push(js);
            this.line(`${this.hoist ? '' : 'let '}${js} = ${isScalarRef ? this.refTo(v.init, scope) : this.expr(v.init, scope)};`);
            continue;
          }
          if (this.hoist) {
            this.hoist.push(js);
            this.line(`${js} = ${this.zero(t)};`);
          } else this.line(`let ${js} = ${this.zero(t)};`);
          scope.vars.set(v.name, { type: t, js, isConst: v.isConst });
          this.initVar({ ...v, type: t }, js, scope, true);
        }
        return;
      case 'expr':
        this.line(`${this.expr(s.e, scope, true)};`);
        return;
      case 'if':
        this.line(`if (${this.cond(s.c, scope)})`);
        this.indented(s.t, scope);
        if (s.f) {
          this.line('else');
          this.indented(s.f, scope);
        }
        return;
      case 'while':
        this.line(`while (${this.cond(s.c, scope)}) {`);
        this.ind += '  ';
        this.line('if (--R.b < 0) yield 0;');
        this.block(s.b, new Scope(scope), true);
        this.ind = this.ind.slice(2);
        this.line('}');
        return;
      case 'do':
        this.line('do {');
        this.ind += '  ';
        this.line('if (--R.b < 0) yield 0;');
        this.block(s.b, new Scope(scope), true);
        this.ind = this.ind.slice(2);
        this.line(`} while (${this.cond(s.c, scope)});`);
        return;
      case 'for': {
        const inner = new Scope(scope);
        this.line('{');
        this.ind += '  ';
        if (s.init) this.stmt(s.init, inner);
        this.line(`for (; ${s.c ? this.cond(s.c, inner) : 'true'}; ${s.step ? this.expr(s.step, inner, true) : ''}) {`);
        this.ind += '  ';
        this.line('if (--R.b < 0) yield 0;');
        this.block(s.b, new Scope(inner), true);
        this.ind = this.ind.slice(2);
        this.line('}');
        this.ind = this.ind.slice(2);
        this.line('}');
        return;
      }
      case 'switch': {
        this.line(`switch (${this.expr(s.e, scope)}) {`);
        this.ind += '  ';
        const inner = new Scope(scope);
        for (const b of s.body) {
          if (b.s === 'case') {
            const c = constEval(b.v, this.prog.enums, this.constMap());
            if (c === null) throw new CppError('a case needs a constant value', b.line);
            this.line(`case ${c}:`);
          } else if (b.s === 'default') this.line('default:');
          else {
            this.ind += '  ';
            this.stmt(b, inner);
            this.ind = this.ind.slice(2);
          }
        }
        this.ind = this.ind.slice(2);
        this.line('}');
        return;
      }
      case 'case':
      case 'default':
        throw new CppError('case outside a switch', s.line);
      case 'break':
        this.line('break;');
        return;
      case 'continue':
        this.line('continue;');
        return;
      case 'return': {
        if (!s.e) {
          this.line('return;');
          return;
        }
        const rt = this.fn?.ret ?? VOID;
        const v = this.expr(s.e, scope);
        this.line(`return ${rt.k === 'ref' ? v : this.convert(v, this.typeOf(s.e, scope), rt)};`);
        return;
      }
    }
  }

  indented(s: Stmt, scope: Scope) {
    if (s.s === 'block') this.block(s, scope);
    else {
      this.line('{');
      this.ind += '  ';
      this.stmt(s, new Scope(scope));
      this.ind = this.ind.slice(2);
      this.line('}');
    }
  }

  /** Initialises a declared variable (globals in __init, locals in place). */
  initVar(v: VarDecl, js: string, scope: Scope, local = false) {
    void local;
    const t = v.type;
    if (t.k === 'obj') {
      this.line(`${js} = ${this.newObj(t.name, v.ctor ?? (v.init?.e === 'init' ? v.init.items : v.init ? [v.init] : []), scope)};`);
      return;
    }
    if (t.k === 'struct' && this.structs.has(t.name)) {
      const st = this.structs.get(t.name)!;
      this.line(`${js} = new S_${t.name}();`);
      // Field defaults written in the struct.
      for (const f of st.fields) if (f.init && !f.isStatic) this.line(`${js}._${f.name} = ${this.initValue(f.init, f.type, scope)};`);
      const ctors = this.methods.get(`${t.name}::${t.name}`) ?? [];
      if (v.ctor || (ctors.length && !v.init)) {
        const args = v.ctor ?? [];
        const c = this.pick(ctors, args, scope, v.line, t.name);
        if (c) this.line(`yield* ${js}.${c.js}(${this.args(c.decl, args, scope)});`);
        else if (args.length) throw new CppError(`${t.name} has no constructor taking ${args.length} value${args.length === 1 ? '' : 's'}`, v.line);
      } else if (v.init) this.line(`${js} = ${this.initValue(v.init, t, scope)};`);
      return;
    }
    if (!v.init) return;
    if (t.k === 'array') {
      if (v.init.e === 'str' && t.of.k === 'int') {
        this.line(`${js} = R.chars(${JSON.stringify(v.init.v)}, ${t.n ?? 'null'});`);
        return;
      }
      this.line(`${js} = ${this.initValue(v.init, t, scope)};`);
      return;
    }
    this.line(`${js} = ${this.initValue(v.init, t, scope)};`);
  }

  /** A JS value for an initializer of a given type (init lists for arrays and structs). */
  initValue(init: Expr, t: Type, scope: Scope): string {
    if (init.e === 'init') {
      if (t.k === 'array') {
        const n = t.n ?? init.items.length;
        const items = init.items.map((it) => (t.of.k === 'array' && it.e === 'str' ? `R.chars(${JSON.stringify(it.v)}, ${t.of.n ?? 'null'})` : this.initValue(it, t.of, scope)));
        return `R.fill([${items.join(', ')}], ${n}, () => ${this.zero(t.of)})`;
      }
      if (t.k === 'struct' && this.structs.has(t.name)) {
        const st = this.structs.get(t.name)!;
        const fields = st.fields.filter((f) => !f.isStatic);
        const sets = init.items.map((it, i) => (fields[i] ? `o._${fields[i].name} = ${this.initValue(it, fields[i].type, scope)};` : '')).join(' ');
        return `((o) => { ${sets} return o; })(new S_${t.name}())`;
      }
      if (t.k === 'obj' && t.name === 'CRGB') return `R.crgb(${init.items.map((i) => this.expr(i, scope)).join(', ')})`;
      if (init.items.length === 1) return this.initValue(init.items[0], t, scope);
      return this.zero(t);
    }
    const st = this.typeOf(init, scope);
    return this.convert(this.expr(init, scope), st, t);
  }

  newObj(name: string, args: Expr[], scope: Scope): string {
    this.uses.add(name);
    return `R.make(${JSON.stringify(name)}, [${args.map((a) => this.arg(a, scope)).join(', ')}])`;
  }

  // ------------------------------------------------------------ expressions

  cond(e: Expr, scope: Scope): string {
    const t = this.typeOf(e, scope);
    const js = this.expr(e, scope);
    if (t.k === 'String' || t.k === 'cstr') return `(${js}).length > 0`;
    return js;
  }

  /** An argument for a library call: values plus a type tag where printing depends on it. */
  arg(e: Expr, scope: Scope): string {
    const t = deref(this.typeOf(e, scope));
    const js = this.expr(e, scope);
    if (t.k === 'int' && t.char) return `R.ch(${js})`;
    if (t.k === 'float') return `R.fl(${js})`;
    if (t.k === 'array' && t.of.k === 'int' && t.of.bits === 8) return `R.cs(${js})`;
    if (t.k === 'ptr' && t.to.k === 'int' && t.to.bits === 8) return `R.cs(${js})`;
    return js;
  }

  /** The JS for an expression; `stmt` when its value is not used. */
  expr(e: Expr, scope: Scope, stmt = false): string {
    switch (e.e) {
      case 'num':
        return e.v < 0 ? `(${e.v})` : String(e.v);
      case 'str':
        return JSON.stringify(e.v);
      case 'this':
        return 'this';
      case 'id': {
        const v = scope.find(e.name);
        if (v) {
          if (v.constValue !== undefined && v.isConst) return v.constValue < 0 ? `(${v.constValue})` : String(v.constValue);
          return v.ref ? `${v.js}.get()` : v.js;
        }
        const pin = this.target.pinNames[e.name];
        if (pin !== undefined) return String(pin);
        if (e.name in CONSTS) return String(CONSTS[e.name][0]);
        if (this.funcs.has(e.name)) return this.funcs.get(e.name)![0].js;
        if (['Serial', 'Serial1', 'Serial2', 'Wire', 'FastLED'].includes(e.name)) {
          this.uses.add(e.name);
          return `R.${e.name}`;
        }
        throw new CppError(`“${e.name}” is not declared`, e.line);
      }
      case 'scope':
        return this.scopeExpr(e, scope);
      case 'cast': {
        const from = this.typeOf(e.a, scope);
        return this.convert(this.expr(e.a, scope), from, e.t);
      }
      case 'sizeof':
        return String(this.sizeOf(e.t ?? this.typeOf(e.a!, scope)));
      case 'comma':
        return `(${e.list.map((x) => this.expr(x, scope, true)).join(', ')})`;
      case 'init':
        return `[${e.items.map((x) => this.expr(x, scope)).join(', ')}]`;
      case 'cond': {
        const t = this.typeOf(e, scope);
        return `(${this.cond(e.c, scope)} ? ${this.convert(this.expr(e.a, scope), this.typeOf(e.a, scope), t)} : ${this.convert(this.expr(e.b, scope), this.typeOf(e.b, scope), t)})`;
      }
      case 'un':
        return this.unaryExpr(e, scope, stmt);
      case 'post':
        return this.incDec(e.a, e.op, false, scope, stmt);
      case 'assign':
        return this.assign(e, scope, stmt);
      case 'bin':
        return this.binary(e, scope);
      case 'index': {
        const t = deref(this.typeOf(e.a, scope));
        const a = this.expr(e.a, scope);
        const i = this.expr(e.i, scope);
        if (t.k === 'String' || t.k === 'cstr') return `R.charAt(${a}, ${i})`;
        if (t.k === 'ptr') return `${a}.at(${i})`;
        if (t.k === 'obj' && t.name === 'Adafruit_NeoPixel') return `${a}.at(${i})`;
        return `${a}[${i}]`;
      }
      case 'member': {
        const t = deref(this.typeOf(e.a, scope));
        const base = this.expr(e.a, scope);
        const obj = e.arrow && t.k === 'ptr' ? (t.to.k === 'struct' ? base : `${base}.at(0)`) : base;
        const st = t.k === 'struct' ? t : t.k === 'ptr' && t.to.k === 'struct' ? t.to : null;
        if (st) return `${obj}._${e.name}`;
        if (t.k === 'obj' && t.name === 'CRGB') return `${obj}.${e.name}`;
        throw new CppError(`${e.name}: not a field here`, e.line);
      }
      case 'call':
        return this.call(e, scope);
    }
  }

  scopeExpr(e: Extract<Expr, { e: 'scope' }>, scope: Scope): string {
    void scope;
    if (e.cls === 'CRGB') {
      this.uses.add('CRGB');
      return `R.crgbNamed(${JSON.stringify(e.name)})`;
    }
    const enumV = this.prog.enums.get(e.name);
    if (enumV !== undefined) return String(enumV);
    if (e.cls === 'Adafruit_NeoPixel') return `R.NeoStatic.${e.name}`;
    throw new CppError(`${e.cls}::${e.name} is not known to the simulator`, e.line);
  }

  sizeOf(t: Type): number {
    const avr = this.intBits === 16;
    switch (t.k) {
      case 'bool':
        return 1;
      case 'int':
        return t.bits / 8;
      case 'float':
        return 4;
      case 'ptr':
      case 'cstr':
        return avr ? 2 : 4;
      case 'String':
        return 6;
      case 'array':
        return (t.n ?? 0) * this.sizeOf(t.of);
      case 'struct': {
        const s = this.structs.get(t.name);
        return s ? s.fields.reduce((a, f) => a + this.sizeOf(f.type), 0) : 1;
      }
      case 'ref':
        return this.sizeOf(t.to);
      default:
        return 1;
    }
  }

  unaryExpr(e: Extract<Expr, { e: 'un' }>, scope: Scope, stmt: boolean): string {
    switch (e.op) {
      case '++':
      case '--':
        return this.incDec(e.a, e.op, true, scope, stmt);
      case '!':
        return `(${this.cond(e.a, scope)} ? 0 : 1)`;
      case '-': {
        const t = this.typeOf(e, scope);
        return this.wrap(`-${this.paren(this.expr(e.a, scope))}`, t);
      }
      case '+':
        return this.expr(e.a, scope);
      case '~': {
        const t = this.typeOf(e, scope);
        return this.wrap(`~${this.paren(this.expr(e.a, scope))}`, t);
      }
      case '&':
        return this.addressOf(e.a, scope);
      case '*': {
        const t = deref(this.typeOf(e.a, scope));
        const js = this.expr(e.a, scope);
        if (t.k === 'ptr' && t.to.k === 'struct') return js;
        if (t.k === 'array') return `${js}[0]`;
        return `${js}.at(0)`;
      }
    }
    throw new CppError(`unknown operator ${e.op}`, e.line);
  }

  paren(s: string): string {
    return /^[\w.$[\]()]+$/.test(s) && !s.startsWith('(') ? s : `(${s})`;
  }

  addressOf(a: Expr, scope: Scope): string {
    const t = deref(this.typeOf(a, scope));
    if (t.k === 'struct' || t.k === 'obj') return this.expr(a, scope);
    if (a.e === 'index') {
      const at = deref(this.typeOf(a.a, scope));
      if (at.k === 'array') return `R.P(${this.expr(a.a, scope)}, ${this.expr(a.i, scope)})`;
      if (at.k === 'ptr') return `${this.expr(a.a, scope)}.add(${this.expr(a.i, scope)})`;
    }
    if (t.k === 'array') return `R.P(${this.expr(a, scope)}, 0)`;
    return this.refTo(a, scope);
  }

  /** A reference object to an lvalue (get/set), for reference parameters and pointers to scalars. */
  refTo(a: Expr, scope: Scope): string {
    if (a.e === 'id') {
      const v = scope.find(a.name);
      if (!v) throw new CppError(`“${a.name}” is not declared`, a.line);
      if (v.ref) return v.js;
      return `R.ref(() => ${v.js}, (x) => { ${v.js} = x; })`;
    }
    if (a.e === 'index') {
      const at = deref(this.typeOf(a.a, scope));
      if (at.k === 'ptr') return `${this.expr(a.a, scope)}.add(${this.expr(a.i, scope)})`;
      return `R.P(${this.expr(a.a, scope)}, ${this.expr(a.i, scope)})`;
    }
    if (a.e === 'member') {
      const t = deref(this.typeOf(a.a, scope));
      const base = this.expr(a.a, scope);
      if (t.k === 'struct' || (t.k === 'ptr' && t.to.k === 'struct')) return `R.F(${base}, "_${a.name}")`;
    }
    if (a.e === 'un' && a.op === '*') return this.expr(a.a, scope);
    // A temporary value: a reference to a copy.
    return `R.val(${this.expr(a, scope)})`;
  }

  /** Converts a JS value of type `from` to type `to` (wrapping integers, making text…). */
  convert(js: string, from: Type, to: Type): string {
    from = deref(from);
    to = deref(to);
    if (to.k === 'int') {
      if (from.k === 'String' || from.k === 'cstr') return js;
      if (from.k === 'int' && from.bits <= to.bits && (from.signed === to.signed || (!from.signed && from.bits < to.bits)) && to.bits !== 64) return js;
      return this.wrap(js, to, from.k === 'float');
    }
    if (to.k === 'bool') {
      if (from.k === 'bool') return js;
      if (from.k === 'String' || from.k === 'cstr') return `((${js}).length > 0 ? 1 : 0)`;
      return `(${js} ? 1 : 0)`;
    }
    if (to.k === 'float') return js;
    if (to.k === 'String') {
      if (from.k === 'String' || from.k === 'cstr') return js;
      return `R.str(${js}, ${JSON.stringify(this.tag(from))})`;
    }
    if (to.k === 'cstr') return from.k === 'String' || from.k === 'cstr' ? js : `R.cs(${js})`;
    if (to.k === 'ptr') {
      if (from.k === 'array') return `R.P(${js}, 0)`;
      if (from.k === 'cstr' || from.k === 'String') return `R.P(R.chars(${js}, null), 0)`;
      return js;
    }
    if (to.k === 'struct') return from.k === 'struct' ? `${js}.clone()` : js;
    return js;
  }

  tag(t: Type): string {
    t = deref(t);
    if (t.k === 'int') return t.char ? 'c' : t.signed ? 'i' : 'u';
    if (t.k === 'float') return 'f';
    if (t.k === 'bool') return 'i';
    if (t.k === 'array' || t.k === 'ptr') return 's';
    return 's';
  }

  /** Wraps an integer expression to its type's width (truncating floats first). */
  wrap(js: string, t: Type, fromFloat = false): string {
    t = deref(t);
    if (t.k === 'bool') return `(${js} ? 1 : 0)`;
    if (t.k !== 'int') return js;
    if (t.bits === 64) return fromFloat ? `Math.trunc(${js})` : js;
    const fn = `${t.signed ? 'i' : 'u'}${t.bits}`;
    return `R.${fn}(${js})`;
  }

  /** The result type of arithmetic on two operand types (C's usual conversions). */
  arith(a: Type, b: Type): Type {
    a = deref(a);
    b = deref(b);
    if (a.k === 'float' || b.k === 'float') return FLOAT;
    type I = Extract<Type, { k: 'int' }>;
    const ai = (a.k === 'int' ? a : int(this.intBits)) as I;
    const bi = (b.k === 'int' ? b : int(this.intBits)) as I;
    const promote = (x: Extract<Type, { k: 'int' }>): Extract<Type, { k: 'int' }> => (x.bits < this.intBits ? (int(this.intBits) as any) : x.bits === this.intBits && x.char ? (int(this.intBits) as any) : x);
    const pa = promote(ai), pb = promote(bi);
    const bits = Math.max(pa.bits, pb.bits) as 16 | 32 | 64;
    const unsigned = (pa.bits === bits && !pa.signed) || (pb.bits === bits && !pb.signed);
    return int(bits, !unsigned);
  }

  binary(e: Extract<Expr, { e: 'bin' }>, scope: Scope): string {
    const ta = deref(this.typeOf(e.a, scope)), tb = deref(this.typeOf(e.b, scope));
    const a = this.expr(e.a, scope), b = this.expr(e.b, scope);
    const isText = (t: Type) => t.k === 'String' || t.k === 'cstr';
    switch (e.op) {
      case '&&':
        return `(${this.cond(e.a, scope)} && ${this.cond(e.b, scope)} ? 1 : 0)`;
      case '||':
        return `(${this.cond(e.a, scope)} || ${this.cond(e.b, scope)} ? 1 : 0)`;
      case '==':
      case '!=':
      case '<':
      case '>':
      case '<=':
      case '>=': {
        const op = e.op === '==' ? '===' : e.op === '!=' ? '!==' : e.op;
        if (isText(ta) || isText(tb)) {
          const sa = isText(ta) ? a : `R.str(${a}, ${JSON.stringify(this.tag(ta))})`;
          const sb = isText(tb) ? b : `R.str(${b}, ${JSON.stringify(this.tag(tb))})`;
          return `(${sa} ${op} ${sb} ? 1 : 0)`;
        }
        if (ta.k === 'ptr' || tb.k === 'ptr') return `(R.peq(${a}, ${b}) ${op === '===' ? '' : '=== false'} ? 1 : 0)`;
        if (ta.k === 'obj' && ta.name === 'CRGB') return `(R.crgbEq(${a}, ${b}) ${op === '===' ? '' : '=== false'} ? 1 : 0)`;
        return `(${this.paren(a)} ${op} ${this.paren(b)} ? 1 : 0)`;
      }
      case '+':
        if (ta.k === 'String' || (tb.k === 'String' && isText(ta))) return `R.cat(${a}, ${tb.k === 'String' || tb.k === 'cstr' ? b : `R.str(${b}, ${JSON.stringify(this.tag(tb))})`})`;
        if (tb.k === 'String') return `R.cat(R.str(${a}, ${JSON.stringify(this.tag(ta))}), ${b})`;
        if (ta.k === 'ptr') return `${a}.add(${b})`;
        if (ta.k === 'array') return `R.P(${a}, ${b})`;
        if (ta.k === 'cstr') return `${a}.slice(${b})`;
        break;
      case '-':
        if (ta.k === 'ptr' && tb.k === 'ptr') return `(${a}.i - ${b}.i)`;
        if (ta.k === 'ptr') return `${a}.add(-(${b}))`;
        break;
    }
    const t = this.arith(ta, tb);
    if (t.k === 'float') {
      if (['&', '|', '^', '<<', '>>', '%'].includes(e.op) && e.op !== '%') throw new CppError(`${e.op} needs whole numbers`, e.line);
      if (e.op === '%') return `R.fmod(${a}, ${b})`;
      return `(${this.paren(a)} ${e.op} ${this.paren(b)})`;
    }
    const it = t as Extract<Type, { k: 'int' }>;
    switch (e.op) {
      case '*':
        return it.bits === 64 ? `(${this.paren(a)} * ${this.paren(b)})` : this.wrap(`Math.imul(${a}, ${b})`, t);
      case '/':
        return this.wrap(`R.idiv(${a}, ${b})`, t);
      case '%':
        return this.wrap(`R.imod(${a}, ${b})`, t);
      case '>>':
        return this.wrap(`${this.paren(a)} ${it.signed ? '>>' : '>>>'} ${this.paren(b)}`, t);
      case '<<': {
        const lt = this.arith(ta, int(this.intBits));
        return this.wrap(`${this.paren(a)} << ${this.paren(b)}`, lt);
      }
      default:
        return this.wrap(`${this.paren(a)} ${e.op} ${this.paren(b)}`, t);
    }
  }

  /** Assignable target: how to read and write it. */
  lvalue(a: Expr, scope: Scope): { get: string; set: (v: string) => string; type: Type } {
    if (a.e === 'id') {
      const v = scope.find(a.name);
      if (!v) throw new CppError(`“${a.name}” is not declared`, a.line);
      if (v.isConst && v.constValue !== undefined) throw new CppError(`${a.name} is a constant`, a.line);
      if (v.ref) return { get: `${v.js}.get()`, set: (x) => `${v.js}.set(${x})`, type: v.type };
      return { get: v.js, set: (x) => `(${v.js} = ${x})`, type: v.type };
    }
    if (a.e === 'index') {
      const at = deref(this.typeOf(a.a, scope));
      const base = this.expr(a.a, scope);
      const idx = this.expr(a.i, scope);
      if (at.k === 'ptr') {
        const tmp = `__p${this.tmp++}`;
        return { get: `${base}.at(${idx})`, set: (x) => `${base}.put(${idx}, ${x})`, type: at.to };
        void tmp;
      }
      if (at.k === 'String') {
        const lv = this.lvalue(a.a, scope);
        return { get: `R.charAt(${base}, ${idx})`, set: (x) => lv.set(`R.setCharAt(${lv.get}, ${idx}, ${x})`), type: CHAR };
      }
      if (at.k === 'obj' && at.name === 'Adafruit_NeoPixel') return { get: `${base}.at(${idx})`, set: (x) => `${base}.put(${idx}, ${x})`, type: int(32, false) };
      if (at.k !== 'array') throw new CppError('this cannot be indexed', a.line);
      return { get: `${base}[${idx}]`, set: (x) => `(${base}[${idx}] = ${x})`, type: at.of };
    }
    if (a.e === 'member') {
      const js = this.expr(a, scope);
      const t = this.typeOf(a, scope);
      return { get: js, set: (x) => `(${js} = ${x})`, type: t };
    }
    if (a.e === 'un' && a.op === '*') {
      const t = deref(this.typeOf(a.a, scope));
      const p = this.expr(a.a, scope);
      return { get: `${p}.at(0)`, set: (x) => `${p}.put(0, ${x})`, type: t.k === 'ptr' ? t.to : int(this.intBits) };
    }
    throw new CppError('this cannot be assigned to', a.line);
  }

  assign(e: Extract<Expr, { e: 'assign' }>, scope: Scope, stmt: boolean): string {
    const lv = this.lvalue(e.a, scope);
    const lt = deref(lv.type);
    if (e.op === '=') {
      if (e.b.e === 'init') return lv.set(this.initValue(e.b, lt, scope));
      const bt = this.typeOf(e.b, scope);
      if (lt.k === 'array') throw new CppError('arrays cannot be assigned: copy them element by element (or with memcpy)', e.line);
      if (lt.k === 'obj' && lt.name === 'CRGB') return lv.set(`R.crgb(${this.expr(e.b, scope)})`);
      return lv.set(this.convert(this.expr(e.b, scope), bt, lt));
    }
    const op = e.op.slice(0, -1);
    if (lt.k === 'String' && op === '+') {
      const bt = deref(this.typeOf(e.b, scope));
      return lv.set(`R.cat(${lv.get}, ${bt.k === 'String' || bt.k === 'cstr' ? this.expr(e.b, scope) : `R.str(${this.expr(e.b, scope)}, ${JSON.stringify(this.tag(bt))})`})`);
    }
    if (lt.k === 'ptr' && (op === '+' || op === '-')) return lv.set(`${lv.get}.add(${op === '-' ? '-' : ''}(${this.expr(e.b, scope)}))`);
    const bin: Expr = { e: 'bin', op, a: e.a, b: e.b, line: e.line };
    const value = this.binary(bin as Extract<Expr, { e: 'bin' }>, scope);
    void stmt;
    return lv.set(this.convert(value, this.typeOf(bin, scope), lt));
  }

  incDec(a: Expr, op: string, prefix: boolean, scope: Scope, stmt: boolean): string {
    const lv = this.lvalue(a, scope);
    const t = deref(lv.type);
    if (t.k === 'ptr') {
      const nv = `${lv.get}.add(${op === '++' ? 1 : -1})`;
      if (prefix || stmt) return lv.set(nv);
      return `(__t = ${lv.get}, ${lv.set(`__t.add(${op === '++' ? 1 : -1})`)}, __t)`;
    }
    const step = op === '++' ? '+ 1' : '- 1';
    if (prefix || stmt) return lv.set(this.wrap(`${lv.get} ${step}`, t));
    return `(__t = ${lv.get}, ${lv.set(this.wrap(`__t ${step}`, t))}, __t)`;
  }

  // ------------------------------------------------------------ calls

  /** Picks an overload for these arguments. */
  pick(list: FuncInfo[], args: Expr[], scope: Scope, line: number, name: string): FuncInfo | null {
    const fits = list.filter((f) => args.length <= f.decl.params.length && args.length >= f.decl.params.filter((p) => p.def === undefined).length);
    if (!fits.length) {
      if (!list.length) return null;
      throw new CppError(`${name} takes ${list.map((f) => f.decl.params.length).join(' or ')} value${list[0].decl.params.length === 1 ? '' : 's'}, not ${args.length}`, line);
    }
    if (fits.length === 1) return fits[0];
    const types = args.map((a) => deref(this.typeOf(a, scope)));
    let best = fits[0], bestScore = -1;
    for (const f of fits) {
      let score = 0;
      f.decl.params.forEach((p, i) => {
        if (i >= types.length) return;
        const pt = deref(p.type);
        const at = types[i];
        if (typeKey(pt) === typeKey(at)) score += 3;
        else if (pt.k === at.k) score += 2;
        else if ((pt.k === 'String' || pt.k === 'cstr' || (pt.k === 'ptr' && pt.to.k === 'int' && pt.to.bits === 8)) && (at.k === 'String' || at.k === 'cstr')) score += 2;
        else if (isNum(pt) && isNum(at)) score += 1;
      });
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  }

  /** Arguments for a user function: references, copies and conversions as its parameters need. */
  args(f: FuncDecl, args: Expr[], scope: Scope): string {
    return f.params
      .map((p, i) => {
        const a = args[i] ?? p.def;
        if (!a) return 'undefined';
        const pt = p.type;
        if (pt.k === 'ref') {
          const to = pt.to;
          if (to.k === 'struct' || to.k === 'obj') return this.expr(a, scope);
          if (to.k === 'array') return this.expr(a, scope);
          return this.refTo(a, scope);
        }
        const at = this.typeOf(a, scope);
        if (pt.k === 'ptr' && deref(at).k === 'array') return `R.P(${this.expr(a, scope)}, 0)`;
        if (pt.k === 'ptr' && (deref(at).k === 'cstr' || deref(at).k === 'String') && pt.to.k === 'int') return `R.P(R.chars(${this.expr(a, scope)}, null), 0)`;
        return this.copyOf(this.convert(this.expr(a, scope), at, pt), deref(pt));
      })
      .join(', ');
  }

  call(e: Extract<Expr, { e: 'call' }>, scope: Scope): string {
    const f = e.f;
    if (f.e === 'id') {
      const name = f.name;
      const local = scope.find(name);
      if (!local) {
        const list = this.funcs.get(name);
        if (list) {
          const fi = this.pick(list, e.args, scope, e.line, name)!;
          return `(yield* ${fi.js}(${this.args(fi.decl, e.args, scope)}))`;
        }
        // A struct "constructor call" used as a value: Point(1, 2).
        if (this.structs.has(name)) {
          const ctors = this.methods.get(`${name}::${name}`) ?? [];
          const c = this.pick(ctors, e.args, scope, e.line, name);
          if (!c) return `new S_${name}()`;
          return `(yield* R.construct(new S_${name}(), (o) => o.${c.js}(${this.args(c.decl, e.args, scope)})))`;
        }
        if (name === 'String') return e.args.length ? `R.String(${e.args.map((a) => this.arg(a, scope)).join(', ')})` : '""';
        if (name === 'CRGB' || name === 'CHSV') return `R.${name === 'CRGB' ? 'crgb' : 'chsv'}(${e.args.map((a) => this.expr(a, scope)).join(', ')})`;
        if (name === 'attachInterrupt') {
          const isr = e.args[1];
          const fn = isr.e === 'id' ? this.funcs.get(isr.name)?.[0]?.js : null;
          if (!fn) throw new CppError('attachInterrupt needs the name of a function', e.line);
          return `R.attachInterrupt(${this.expr(e.args[0], scope)}, ${fn}, ${this.expr(e.args[2], scope)})`;
        }
        if (name in CORE || VOID_CORE.has(name)) {
          const raw = name === 'sprintf' ? 2 : name === 'snprintf' ? 3 : Infinity;
          const args = e.args.map((a, i) => (i >= raw ? this.arg(a, scope) : this.expr(a, scope))).join(', ');
          if (['min', 'max', 'abs', 'constrain', 'map', 'sq'].includes(name)) {
            const t = this.typeOf(e, scope);
            return this.convert(`R.${name}(${args})`, FLOAT, t);
          }
          return WAITS.has(name) ? `(yield* R.${name}(${args}))` : `R.${name}(${args})`;
        }
        if (name === 'printf') return `R.Serial.printf(${e.args.map((a) => this.arg(a, scope)).join(', ')})`;
        throw new CppError(`“${name}” is not declared (or not available in the simulator)`, e.line);
      }
    }
    if (f.e === 'member') return this.methodCall(f, e.args, scope, e.line);
    if (f.e === 'scope') {
      if (f.cls === 'Adafruit_NeoPixel' || f.cls === 'strip') return `R.NeoStatic.${f.name}(${e.args.map((a) => this.expr(a, scope)).join(', ')})`;
      throw new CppError(`${f.cls}::${f.name} is not supported by the simulator`, e.line);
    }
    // Calling through a pointer to a function is not supported.
    throw new CppError('this cannot be called', e.line);
  }

  methodCall(f: Extract<Expr, { e: 'member' }>, args: Expr[], scope: Scope, line: number): string {
    const t = deref(this.typeOf(f.a, scope));
    const base = this.expr(f.a, scope);
    const st = t.k === 'struct' ? t.name : t.k === 'ptr' && t.to.k === 'struct' ? t.to.name : null;
    if (st) {
      const list = this.methods.get(`${st}::${f.name}`) ?? [];
      const m = this.pick(list, args, scope, line, f.name);
      if (!m) throw new CppError(`${st} has no method ${f.name}`, line);
      return `(yield* ${base}.${m.js}(${this.args(m.decl, args, scope)}))`;
    }
    const a = args.map((x) => this.arg(x, scope)).join(', ');
    if (t.k === 'String' || t.k === 'cstr') {
      // Arduino's String methods that change the string change the variable.
      if (['trim', 'toUpperCase', 'toLowerCase', 'remove', 'replace', 'concat', 'setCharAt', 'reserve'].includes(f.name)) {
        const lv = this.lvalue(f.a, scope);
        if (f.name === 'reserve') return '0';
        return `(${lv.set(`R.S.${f.name}(${lv.get}${a ? ', ' + a : ''})`)}, 0)`;
      }
      return `R.S.${f.name}(${base}${a ? ', ' + a : ''})`;
    }
    if (t.k === 'obj' || (t.k === 'ptr' && t.to.k === 'obj')) {
      const blocking = ['readStringUntil', 'readString', 'readBytes', 'readBytesUntil', 'parseInt', 'parseFloat', 'find'].includes(f.name);
      return blocking ? `(yield* ${base}.${f.name}(${a}))` : `${base}.${f.name}(${a})`;
    }
    throw new CppError(`${f.name}: cannot call a method here`, line);
  }

  // ------------------------------------------------------------ types of expressions

  typeOf(e: Expr, scope: Scope): Type {
    switch (e.e) {
      case 'num':
        return e.t;
      case 'str':
        return CSTR;
      case 'this':
        return this.cls ? { k: 'ptr', to: { k: 'struct', name: this.cls.name } } : VOID;
      case 'id': {
        const v = scope.find(e.name);
        if (v) return v.type;
        if (this.target.pinNames[e.name] !== undefined) return int(this.intBits);
        if (e.name in CONSTS) return CONSTS[e.name][1];
        if (['Serial', 'Serial1', 'Serial2'].includes(e.name)) return { k: 'obj', name: 'HardwareSerial' };
        if (e.name === 'Wire') return { k: 'obj', name: 'TwoWire' };
        if (e.name === 'FastLED') return { k: 'obj', name: 'FastLED' };
        if (this.funcs.has(e.name)) return { k: 'fn', name: e.name };
        return int(this.intBits);
      }
      case 'scope':
        if (e.cls === 'CRGB') return { k: 'obj', name: 'CRGB' };
        return int(32, false);
      case 'cast':
        return e.t;
      case 'sizeof':
        return int(this.intBits, false);
      case 'comma':
        return this.typeOf(e.list[e.list.length - 1], scope);
      case 'init':
        return VOID;
      case 'cond': {
        const a = deref(this.typeOf(e.a, scope)), b = deref(this.typeOf(e.b, scope));
        if (a.k === 'String' || b.k === 'String') return STRING;
        if (a.k === 'cstr' && b.k === 'cstr') return CSTR;
        if (isNum(a) && isNum(b)) return this.arith(a, b);
        return a;
      }
      case 'un': {
        const a = deref(this.typeOf(e.a, scope));
        if (e.op === '!') return BOOL;
        if (e.op === '&') return a.k === 'array' ? { k: 'ptr', to: a.of } : { k: 'ptr', to: a };
        if (e.op === '*') return a.k === 'ptr' ? a.to : a.k === 'array' ? a.of : int(this.intBits);
        if (e.op === '++' || e.op === '--') return a;
        return a.k === 'float' ? FLOAT : this.arith(a, int(this.intBits));
      }
      case 'post':
        return deref(this.typeOf(e.a, scope));
      case 'assign':
        return deref(this.typeOf(e.a, scope));
      case 'bin': {
        if (['&&', '||', '==', '!=', '<', '>', '<=', '>='].includes(e.op)) return BOOL;
        const a = deref(this.typeOf(e.a, scope)), b = deref(this.typeOf(e.b, scope));
        if (e.op === '+' && (a.k === 'String' || b.k === 'String')) return STRING;
        if ((e.op === '+' || e.op === '-') && a.k === 'ptr') return e.op === '-' && b.k === 'ptr' ? int(this.intBits) : a;
        if (e.op === '+' && a.k === 'array') return { k: 'ptr', to: a.of };
        if (e.op === '+' && a.k === 'cstr') return CSTR;
        if (e.op === '<<' || e.op === '>>') return this.arith(a, int(this.intBits));
        return this.arith(a, b);
      }
      case 'index': {
        const a = deref(this.typeOf(e.a, scope));
        if (a.k === 'array') return a.of;
        if (a.k === 'ptr') return a.to;
        if (a.k === 'String' || a.k === 'cstr') return CHAR;
        if (a.k === 'obj' && a.name === 'Adafruit_NeoPixel') return int(32, false);
        return int(this.intBits);
      }
      case 'member': {
        const a = deref(this.typeOf(e.a, scope));
        const st = a.k === 'struct' ? a.name : a.k === 'ptr' && a.to.k === 'struct' ? a.to.name : null;
        if (st) {
          const f = this.structs.get(st)?.fields.find((x) => x.name === e.name);
          if (f) return f.type;
        }
        if (a.k === 'obj' && a.name === 'CRGB') return int(8, false);
        return int(this.intBits);
      }
      case 'call':
        return this.callType(e, scope);
    }
  }

  callType(e: Extract<Expr, { e: 'call' }>, scope: Scope): Type {
    const f = e.f;
    if (f.e === 'id') {
      const list = this.funcs.get(f.name);
      if (list && !scope.find(f.name)) {
        const fi = this.pick(list, e.args, scope, e.line, f.name);
        return fi ? deref(fi.decl.ret) : VOID;
      }
      if (this.structs.has(f.name)) return { k: 'struct', name: f.name };
      if (f.name === 'String') return STRING;
      if (f.name === 'CRGB' || f.name === 'CHSV') return { k: 'obj', name: 'CRGB' };
      if (['min', 'max', 'abs', 'constrain', 'sq'].includes(f.name)) {
        const ts = e.args.map((a) => this.typeOf(a, scope));
        return ts.reduce((x, y) => this.arith(x, y), ts[0] ?? int(this.intBits));
      }
      if (f.name === 'map') return int(32);
      if (f.name in CORE) return CORE[f.name];
      return VOID;
    }
    if (f.e === 'member') {
      const t = deref(this.typeOf(f.a, scope));
      const st = t.k === 'struct' ? t.name : t.k === 'ptr' && t.to.k === 'struct' ? t.to.name : null;
      if (st) {
        const list = this.methods.get(`${st}::${f.name}`) ?? [];
        const m = this.pick(list, e.args, scope, e.line, f.name);
        return m ? deref(m.decl.ret) : VOID;
      }
      if (t.k === 'String' || t.k === 'cstr') return STRING_METHODS[f.name] ?? STRING;
      if (t.k === 'obj') return OBJ_METHODS[`${t.name}.${f.name}`] ?? OBJ_METHODS[f.name] ?? int(32);
    }
    if (f.e === 'scope' && f.cls === 'Adafruit_NeoPixel') return int(32, false);
    return int(this.intBits);
  }
}

const STRING_METHODS: Record<string, Type> = {
  length: int(32, false), charAt: CHAR, indexOf: int(32), lastIndexOf: int(32), toInt: int(32), toFloat: FLOAT, toDouble: FLOAT, equals: BOOL, equalsIgnoreCase: BOOL, startsWith: BOOL,
  endsWith: BOOL, compareTo: int(32), isEmpty: BOOL, substring: STRING, c_str: CSTR, trim: VOID, toUpperCase: VOID, toLowerCase: VOID, remove: VOID, replace: VOID, concat: BOOL, setCharAt: VOID,
};

const OBJ_METHODS: Record<string, Type> = {
  'HardwareSerial.available': int(16), 'HardwareSerial.read': int(16), 'HardwareSerial.peek': int(16), 'HardwareSerial.readString': STRING, 'HardwareSerial.readStringUntil': STRING,
  'HardwareSerial.parseInt': int(32), 'HardwareSerial.parseFloat': FLOAT, 'HardwareSerial.print': int(16), 'HardwareSerial.println': int(16), 'HardwareSerial.write': int(16), 'HardwareSerial.availableForWrite': int(16),
  'TwoWire.endTransmission': int(8, false), 'TwoWire.requestFrom': int(8, false), 'TwoWire.read': int(16), 'TwoWire.available': int(16),
  'Servo.read': int(16), 'Servo.attached': BOOL, 'Servo.attach': int(8, false),
  'Adafruit_NeoPixel.numPixels': int(16, false), 'Adafruit_NeoPixel.getPixelColor': int(32, false), 'Adafruit_NeoPixel.Color': int(32, false), 'Adafruit_NeoPixel.ColorHSV': int(32, false),
  'Adafruit_NeoPixel.gamma32': int(32, false), 'Adafruit_NeoPixel.gamma8': int(8, false), 'Adafruit_NeoPixel.getBrightness': int(8, false), 'Adafruit_NeoPixel.canShow': BOOL,
  'DHT.readTemperature': FLOAT, 'DHT.readHumidity': FLOAT, 'DHT.computeHeatIndex': FLOAT,
  'NewPing.ping_cm': int(32, false), 'NewPing.ping': int(32, false), 'NewPing.ping_in': int(32, false), 'NewPing.ping_median': int(32, false),
  'TM1637Display.encodeDigit': int(8, false),
};

/** Whether a function has a switch with case labels below its top level (inside loops or blocks). */
function needsFlat(s: Stmt): boolean {
  switch (s.s) {
    case 'switch':
      return s.body.some((b) => b.s !== 'case' && b.s !== 'default' && containsCase(b)) || s.body.some(needsFlat);
    case 'block':
      return s.body.some(needsFlat);
    case 'if':
      return needsFlat(s.t) || (!!s.f && needsFlat(s.f));
    case 'while':
    case 'do':
    case 'for':
      return needsFlat(s.b);
    default:
      return false;
  }
}

function containsCase(s: Stmt): boolean {
  switch (s.s) {
    case 'case':
    case 'default':
      return true;
    case 'block':
      return s.body.some(containsCase);
    case 'if':
      return containsCase(s.t) || (!!s.f && containsCase(s.f));
    case 'while':
    case 'do':
      return containsCase(s.b);
    case 'for':
      return containsCase(s.b);
    default:
      return false;
  }
}

/** Translates a sketch to JavaScript (the body of a function taking the runtime `R`). */
export function compileSketch(src: string, target: Target): Compiled {
  const intBits: 16 | 32 = ['uno', 'nano', 'mega'].includes(target.board) ? 16 : 32;
  const pre = preprocess(src, boardDefines(target.board));
  const parser = new Parser(pre.tokens, intBits);
  const prog = parser.program();
  const em = new Emitter(prog, target);
  if (!prog.funcs.some((f) => f.name === 'setup' && f.body) && !prog.funcs.some((f) => f.name === 'loop' && f.body)) throw new CppError('a sketch needs setup() and loop()', 1);
  for (const g of prog.globals) if (RESERVED_JS.has(g.name)) throw new CppError(`${g.name} cannot be used as a name`, g.line);
  const js = em.run();
  let last = 0;
  const lineMap = js.split('\n').map((l) => {
    const m = / \/\/@(\d+)$/.exec(l);
    if (m) last = Number(m[1]);
    return last;
  });
  return { js, uses: em.uses, lineMap };
}
