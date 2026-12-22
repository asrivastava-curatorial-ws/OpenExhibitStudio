// ActionScript 3 parser: packages, classes, interfaces, functions and statements (frame scripts are
// statement lists) into the syntax tree of ast.ts. Semicolons may be left out where a line ends.

import { Lexer, SyntaxErr, RESERVED, type Token } from './lexer';
import type { ClassDecl, Definition, Expr, Field, Func, InterfaceDecl, Loc, Method, PackageDef, Param, Program, Stmt, TypeRef, VarDecl } from './ast';

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=']);

/** Binary operators by precedence (higher binds tighter). */
const BIN_PREC: Record<string, number> = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6, '===': 6, '!==': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7, instanceof: 7, in: 7, is: 7, as: 7,
  '<<': 8, '>>': 8, '>>>': 8,
  '+': 9, '-': 9,
  '*': 10, '/': 10, '%': 10,
};

const ATTRS = new Set(['public', 'private', 'protected', 'internal', 'static', 'final', 'dynamic', 'override', 'native', 'virtual', 'prototype']);

export class Parser {
  private lx: Lexer;
  private buf: Token[] = [];
  private last: Token;
  /** Inside a for(…) head before `in` may mean for-in. */
  private noIn = false;

  constructor(src: string, private file = '') {
    this.lx = new Lexer(src);
    this.last = { kind: 'eof', value: '', line: 1, col: 1, pos: 0, end: 0, nl: false };
  }

  // ------------------------------------------------------------ tokens

  private peek(n = 0): Token {
    while (this.buf.length <= n) this.buf.push(this.lx.next());
    return this.buf[n];
  }

  private nextTok(): Token {
    const t = this.peek();
    this.buf.shift();
    this.last = t;
    return t;
  }

  private is(value: string, n = 0): boolean {
    const t = this.peek(n);
    return (t.kind === 'punct' || t.kind === 'name') && t.value === value;
  }

  private isPunct(value: string, n = 0): boolean {
    const t = this.peek(n);
    return t.kind === 'punct' && t.value === value;
  }

  private eat(value: string): boolean {
    if (this.is(value)) {
      this.nextTok();
      return true;
    }
    return false;
  }

  private loc(t: Token = this.peek()): Loc {
    return { line: t.line, col: t.col };
  }

  private describe(t: Token): string {
    if (t.kind === 'eof') return 'the end of the code';
    if (t.kind === 'str') return `the string "${t.value.slice(0, 20)}"`;
    if (t.kind === 'regex') return 'a regular expression';
    return `“${t.value}”`;
  }

  private fail(msg: string, t: Token = this.peek(), code = 1084): never {
    throw new SyntaxErr(msg, t.line, t.col, code);
  }

  private expect(value: string, what?: string): Token {
    const t = this.peek();
    if ((t.kind === 'punct' || t.kind === 'name') && t.value === value) return this.nextTok();
    this.fail(`Syntax error: expecting ${what ?? `“${value}”`} before ${this.describe(t)}.`, t);
  }

  /** Closes Vector.<T>: a “>>” or “>=” token gives up its first “>”. */
  private expectCloseAngle() {
    const t = this.peek();
    if (t.kind === 'punct' && t.value === '>') {
      this.nextTok();
      return;
    }
    if (t.kind === 'punct' && t.value.startsWith('>') && t.value.length > 1) {
      this.buf[0] = { ...t, value: t.value.slice(1), col: t.col + 1, pos: t.pos + 1, nl: false };
      return;
    }
    this.fail(`Syntax error: expecting “>” to close the type before ${this.describe(t)}.`, t);
  }

  private ident(what = 'a name'): Token {
    const t = this.peek();
    if (t.kind === 'name' && !RESERVED.has(t.value)) return this.nextTok();
    if (t.kind === 'name') this.fail(`Syntax error: “${t.value}” is a reserved word and cannot be used as ${what}.`, t);
    this.fail(`Syntax error: expecting ${what} before ${this.describe(t)}.`, t);
  }

  /** A name after a dot may be a keyword (obj.default, e.delete). */
  private propName(): string {
    const t = this.peek();
    if (t.kind === 'name') return this.nextTok().value;
    this.fail(`Syntax error: expecting a property name before ${this.describe(t)}.`, t);
  }

  /** End of a statement: a semicolon, or a line break / closing brace / the end before the next token. */
  private semicolon() {
    const t = this.peek();
    if (t.kind === 'punct' && t.value === ';') {
      this.nextTok();
      return;
    }
    if ((t.kind === 'punct' && t.value === '}') || t.kind === 'eof' || t.nl) return;
    this.fail(`Syntax error: expecting a semicolon (or a new line) before ${this.describe(t)}.`, t);
  }

  // ------------------------------------------------------------ programs

  /** A .as file or a frame script. */
  parseProgram(): Program {
    const prog: Program = { defs: [], body: [], imports: [] };
    while (this.peek().kind !== 'eof') {
      if (this.is('package') && !this.isPunct('.', 1) && !this.isPunct('(', 1)) {
        this.packageBlock(prog);
        continue;
      }
      // Classes and interfaces after the package (helpers of the file), or at the top of a script.
      const attrs = this.attributes(true);
      if (this.is('class') || this.is('interface')) {
        prog.defs.push(this.classOrInterface('', attrs.list, [...prog.imports]));
        continue;
      }
      if (attrs.list.length) {
        if (this.is('function') || this.is('var') || this.is('const')) {
          const st = this.statement();
          prog.body.push(st);
          continue;
        }
        this.fail(`Syntax error: “${attrs.list.join(' ')}” must be followed by a class, function or variable.`);
      }
      const st = this.statement();
      if (st.k === 'import') prog.imports.push(st.name);
      prog.body.push(st);
    }
    return prog;
  }

  private packageBlock(prog: Program) {
    this.expect('package');
    let pkg = '';
    if (this.peek().kind === 'name' && !this.isPunct('{')) pkg = this.dottedName();
    this.expect('{');
    const imports: string[] = [];
    while (!this.isPunct('}')) {
      if (this.peek().kind === 'eof') this.fail('Syntax error: the package is not closed (a “}” is missing).');
      if (this.isPunct('[')) {
        this.metadata();
        continue;
      }
      if (this.is('import')) {
        const t = this.nextTok();
        const name = this.importName();
        this.semicolon();
        imports.push(name);
        prog.imports.push(name);
        void t;
        continue;
      }
      if (this.eat(';')) continue;
      if (this.is('use')) {
        this.nextTok();
        while (!this.isPunct(';') && !this.peek().nl && this.peek().kind !== 'eof' && !this.isPunct('}')) this.nextTok();
        this.semicolon();
        continue;
      }
      if (this.is('include')) {
        this.fail('include is not supported: put the code in a class or a frame script.', this.peek(), 1093);
      }
      const attrs = this.attributes(false);
      if (this.is('class') || this.is('interface')) {
        prog.defs.push(this.classOrInterface(pkg, attrs.list, imports));
        continue;
      }
      if (this.is('function')) {
        const loc = this.loc();
        this.nextTok();
        const name = this.ident('a function name').value;
        const f = this.functionRest(name, loc);
        prog.defs.push({ kind: 'pkgfunc', name, pkg, f, imports, loc, file: this.file } satisfies PackageDef);
        continue;
      }
      if (this.is('var') || this.is('const')) {
        const loc = this.loc();
        const isConst = this.nextTok().value === 'const';
        const decls = this.varDecls();
        this.semicolon();
        for (const d of decls) prog.defs.push({ kind: 'pkgvar', name: d.name, pkg, decl: d, isConst, imports, loc, file: this.file });
        continue;
      }
      if (this.is('namespace')) {
        this.nextTok();
        this.ident();
        if (this.eat('=')) this.assignment();
        this.semicolon();
        continue;
      }
      this.fail(`Syntax error: a package holds classes, interfaces, functions and variables, not ${this.describe(this.peek())}.`);
    }
    this.expect('}');
  }

  private dottedName(): string {
    let s = this.ident('a package name').value;
    while (this.isPunct('.') && this.peek(1).kind === 'name') {
      this.nextTok();
      s += '.' + this.nextTok().value;
    }
    return s;
  }

  private importName(): string {
    let s = this.propName();
    while (this.eat('.')) {
      if (this.eat('*')) return s + '.*';
      s += '.' + this.propName();
    }
    return s;
  }

  /** [Embed(source="…")], [SWF(width=…)], [Event(…)]: read and ignored. */
  private metadata() {
    this.expect('[');
    let depth = 1;
    while (depth > 0) {
      const t = this.nextTok();
      if (t.kind === 'eof') this.fail('Syntax error: metadata ([…]) is not closed.', t);
      if (t.kind === 'punct' && t.value === '[') depth++;
      else if (t.kind === 'punct' && t.value === ']') depth--;
    }
  }

  private attributes(topLevel: boolean): { list: string[] } {
    const list: string[] = [];
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'name') break;
      if (ATTRS.has(t.value)) {
        // "static" and friends could also be plain names in expressions at the top of a script.
        const n = this.peek(1);
        if (topLevel && n.kind === 'punct' && !['{'].includes(n.value)) break;
        list.push(this.nextTok().value);
        continue;
      }
      // A user namespace as an attribute: mx_internal function f()
      if (!RESERVED.has(t.value) && this.peek(1).kind === 'name' && ['function', 'var', 'const'].includes(this.peek(1).value) && !this.peek(1).nl) {
        list.push(this.nextTok().value);
        continue;
      }
      break;
    }
    return { list };
  }

  private classOrInterface(pkg: string, attrs: string[], imports: string[]): ClassDecl | InterfaceDecl {
    const loc = this.loc();
    if (this.eat('interface')) {
      const name = this.ident('an interface name').value;
      const ext: TypeRef[] = [];
      if (this.eat('extends')) do ext.push(this.typeRef()); while (this.eat(','));
      this.expect('{');
      const methods: InterfaceDecl['methods'] = [];
      while (!this.isPunct('}')) {
        if (this.peek().kind === 'eof') this.fail(`Syntax error: the interface ${name} is not closed.`);
        if (this.isPunct('[')) {
          this.metadata();
          continue;
        }
        if (this.eat(';')) continue;
        this.attributes(false);
        const mloc = this.loc();
        this.expect('function', 'a function in the interface');
        let accessor: 'get' | 'set' | null = null;
        if ((this.is('get') || this.is('set')) && this.peek(1).kind === 'name') accessor = this.nextTok().value as 'get' | 'set';
        const mname = this.propName();
        this.paramsList();
        if (this.eat(':')) this.typeRef();
        this.semicolon();
        methods.push({ name: mname, accessor, loc: mloc });
      }
      this.expect('}');
      return { kind: 'interface', name, pkg, ext, methods, imports: [...imports], loc, file: this.file };
    }
    this.expect('class');
    const name = this.ident('a class name').value;
    let ext: TypeRef | null = null;
    const impl: TypeRef[] = [];
    if (this.eat('extends')) ext = this.typeRef();
    if (this.eat('implements')) do impl.push(this.typeRef()); while (this.eat(','));
    this.expect('{', '“{” to start the class');
    const cls: ClassDecl = { kind: 'class', name, pkg, attrs, ext, impl, fields: [], methods: [], statics: [], imports: [...imports], loc, file: this.file };
    while (!this.isPunct('}')) {
      if (this.peek().kind === 'eof') this.fail(`Syntax error: the class ${name} is not closed (a “}” is missing).`);
      if (this.isPunct('[')) {
        this.metadata();
        continue;
      }
      if (this.eat(';')) continue;
      if (this.is('import')) {
        this.nextTok();
        cls.imports.push(this.importName());
        this.semicolon();
        continue;
      }
      if (this.is('use') || this.is('namespace')) {
        this.nextTok();
        while (!this.isPunct(';') && !this.peek().nl && this.peek().kind !== 'eof') this.nextTok();
        this.semicolon();
        continue;
      }
      const start = this.peek();
      const a = this.attributes(false).list;
      const isStatic = a.includes('static');
      const access = a.find((x) => ['public', 'private', 'protected', 'internal'].includes(x)) ?? 'internal';
      if (this.is('var') || this.is('const')) {
        const isConst = this.nextTok().value === 'const';
        for (const d of this.varDecls()) cls.fields.push({ kind: 'field', name: d.name, type: d.type, init: d.init, isStatic, isConst, access, loc: d.loc } satisfies Field);
        this.semicolon();
        continue;
      }
      if (this.is('function')) {
        const mloc = this.loc();
        this.nextTok();
        let accessor: 'get' | 'set' | null = null;
        if ((this.is('get') || this.is('set')) && this.peek(1).kind === 'name') accessor = this.nextTok().value as 'get' | 'set';
        const mname = this.propName();
        if (a.includes('native')) {
          this.paramsList();
          if (this.eat(':')) this.typeRef();
          this.semicolon();
          continue;
        }
        const f = this.functionRest(mname, mloc);
        cls.methods.push({ kind: 'method', name: mname, accessor, isStatic, override: a.includes('override'), access, f, loc: mloc } satisfies Method);
        continue;
      }
      if (a.length) this.fail(`Syntax error: expecting var, const or function after “${a.join(' ')}”.`, start);
      // A statement in the class body runs when the class is set up.
      cls.statics.push(this.statement());
    }
    this.expect('}');
    return cls;
  }

  // ------------------------------------------------------------ types, functions

  typeRef(): TypeRef {
    const loc = this.loc();
    if (this.eat('*')) return { name: '*', loc };
    if (this.eat('void')) return { name: 'void', loc };
    let name = this.propName();
    while (this.isPunct('.') && this.peek(1).kind === 'name') {
      this.nextTok();
      name += '.' + this.nextTok().value;
    }
    if (this.eat('.<')) {
      const arg = this.typeRef();
      this.expectCloseAngle();
      return { name, arg, loc };
    }
    return { name, loc };
  }

  private paramsList(): { params: Param[]; rest: Param | null } {
    this.expect('(');
    const params: Param[] = [];
    let rest: Param | null = null;
    if (!this.isPunct(')')) {
      do {
        const loc = this.loc();
        if (this.eat('...')) {
          const name = this.ident('a parameter name').value;
          let type: TypeRef | null = null;
          if (this.eat(':')) type = this.typeRef();
          rest = { name, type, init: null, loc };
          break;
        }
        const name = this.ident('a parameter name').value;
        let type: TypeRef | null = null;
        if (this.eat(':')) type = this.typeRef();
        let init: Expr | null = null;
        if (this.eat('=')) init = this.assignment();
        params.push({ name, type, init, loc });
      } while (this.eat(','));
    }
    this.expect(')');
    return { params, rest };
  }

  /** After `function name`: parameters, return type and body. */
  private functionRest(name: string | null, loc: Loc): Func {
    const { params, rest } = this.paramsList();
    let ret: TypeRef | null = null;
    if (this.eat(':')) ret = this.typeRef();
    const body = this.blockBody();
    return { name, params, rest, ret, body, loc, endLine: this.last.line };
  }

  private blockBody(): Stmt[] {
    this.expect('{', '“{”');
    const body: Stmt[] = [];
    while (!this.isPunct('}')) {
      if (this.peek().kind === 'eof') this.fail('Syntax error: a block is not closed (a “}” is missing).');
      body.push(this.statement());
    }
    this.expect('}');
    return body;
  }

  private varDecls(): VarDecl[] {
    const out: VarDecl[] = [];
    do {
      const loc = this.loc();
      const name = this.ident('a variable name').value;
      let type: TypeRef | null = null;
      if (this.eat(':')) type = this.typeRef();
      let init: Expr | null = null;
      if (this.eat('=')) init = this.assignment();
      out.push({ name, type, init, loc });
    } while (this.eat(','));
    return out;
  }

  // ------------------------------------------------------------ statements

  statement(): Stmt {
    const t = this.peek();
    const loc = this.loc(t);
    if (t.kind === 'punct') {
      if (t.value === '{') return { k: 'block', body: this.blockBody(), loc };
      if (t.value === ';') {
        this.nextTok();
        return { k: 'empty', loc };
      }
    }
    if (t.kind === 'name') {
      // Labels: name: statement
      if (!RESERVED.has(t.value) && this.isPunct(':', 1) && !this.isPunct('::', 1)) {
        this.nextTok();
        this.nextTok();
        return { k: 'label', label: t.value, body: this.statement(), loc };
      }
      switch (t.value) {
        case 'var':
        case 'const': {
          this.nextTok();
          const decls = this.varDecls();
          this.semicolon();
          return { k: 'var', isConst: t.value === 'const', decls, loc };
        }
        case 'function':
          if (this.peek(1).kind === 'name') {
            this.nextTok();
            const name = this.ident('a function name').value;
            return { k: 'function', f: this.functionRest(name, loc), loc };
          }
          break;
        case 'if': {
          this.nextTok();
          this.expect('(');
          const test = this.expression();
          this.expect(')');
          const yes = this.statement();
          const no = this.eat('else') ? this.statement() : null;
          return { k: 'if', test, yes, no, loc };
        }
        case 'for':
          return this.forStatement();
        case 'while': {
          this.nextTok();
          this.expect('(');
          const test = this.expression();
          this.expect(')');
          return { k: 'while', test, body: this.statement(), loc };
        }
        case 'do': {
          this.nextTok();
          const body = this.statement();
          this.expect('while');
          this.expect('(');
          const test = this.expression();
          this.expect(')');
          this.eat(';');
          return { k: 'do', body, test, loc };
        }
        case 'switch':
          return this.switchStatement();
        case 'break':
        case 'continue': {
          this.nextTok();
          let label: string | null = null;
          const n = this.peek();
          if (n.kind === 'name' && !n.nl && !RESERVED.has(n.value)) label = this.nextTok().value;
          this.semicolon();
          return { k: t.value, label, loc } as Stmt;
        }
        case 'return': {
          this.nextTok();
          let arg: Expr | null = null;
          const n = this.peek();
          if (!n.nl && !(n.kind === 'punct' && (n.value === ';' || n.value === '}')) && n.kind !== 'eof') arg = this.expression();
          this.semicolon();
          return { k: 'return', arg, loc };
        }
        case 'throw': {
          this.nextTok();
          if (this.peek().nl) this.fail('Syntax error: throw needs a value on the same line.');
          const arg = this.expression();
          this.semicolon();
          return { k: 'throw', arg, loc };
        }
        case 'try':
          return this.tryStatement();
        case 'with': {
          this.nextTok();
          this.expect('(');
          const obj = this.expression();
          this.expect(')');
          return { k: 'with', obj, body: this.statement(), loc };
        }
        case 'import': {
          this.nextTok();
          const name = this.importName();
          this.semicolon();
          return { k: 'import', name, loc };
        }
        case 'use': {
          this.nextTok();
          while (!this.isPunct(';') && !this.peek().nl && this.peek().kind !== 'eof' && !this.isPunct('}')) this.nextTok();
          this.semicolon();
          return { k: 'ignored', what: 'use namespace', loc };
        }
        case 'default':
          if (this.is('xml', 1)) {
            while (!this.isPunct(';') && !this.peek().nl && this.peek().kind !== 'eof') this.nextTok();
            this.semicolon();
            return { k: 'ignored', what: 'default xml namespace', loc };
          }
          break;
        case 'include':
          if (this.peek(1).kind === 'str') this.fail('include is not supported: put the code in a class or a frame script.', t, 1093);
          break;
        case 'class':
        case 'interface':
        case 'package':
          this.fail(`Syntax error: a ${t.value} cannot be defined here (only in an ActionScript file).`, t, 1131);
      }
    }
    const e = this.expression();
    this.semicolon();
    return { k: 'expr', e, loc };
  }

  private forStatement(): Stmt {
    const loc = this.loc();
    this.expect('for');
    const each = this.is('each') && this.isPunct('(', 1) ? (this.nextTok(), true) : false;
    this.expect('(');
    let init: Stmt | null = null;
    const save = this.noIn;
    this.noIn = true;
    if (this.is('var') || this.is('const')) {
      const vloc = this.loc();
      const isConst = this.nextTok().value === 'const';
      const decls = this.varDecls();
      this.noIn = save;
      if (this.eat('in')) {
        if (decls.length !== 1) this.fail('Syntax error: for-in declares one variable.');
        const right = this.expression();
        this.expect(')');
        return { k: 'forin', each, left: { decl: decls[0], target: null }, right, body: this.statement(), loc };
      }
      init = { k: 'var', isConst, decls, loc: vloc };
    } else if (!this.isPunct(';')) {
      const eloc = this.loc();
      const e = this.expression();
      this.noIn = save;
      if (this.eat('in')) {
        const right = this.expression();
        this.expect(')');
        return { k: 'forin', each, left: { decl: null, target: e }, right, body: this.statement(), loc };
      }
      init = { k: 'expr', e, loc: eloc };
    }
    this.noIn = save;
    if (each) this.fail('Syntax error: for each needs “in” (for each (var x in list)).');
    this.expect(';');
    const test = this.isPunct(';') ? null : this.expression();
    this.expect(';');
    const update = this.isPunct(')') ? null : this.expression();
    this.expect(')');
    return { k: 'for', init, test, update, body: this.statement(), loc };
  }

  private switchStatement(): Stmt {
    const loc = this.loc();
    this.expect('switch');
    this.expect('(');
    const disc = this.expression();
    this.expect(')');
    this.expect('{');
    const cases: { test: Expr | null; body: Stmt[]; loc: Loc }[] = [];
    while (!this.isPunct('}')) {
      const cloc = this.loc();
      let test: Expr | null = null;
      if (this.eat('case')) test = this.expression();
      else this.expect('default', '“case” or “default”');
      this.expect(':');
      const body: Stmt[] = [];
      while (!this.is('case') && !this.is('default') && !this.isPunct('}')) {
        if (this.peek().kind === 'eof') this.fail('Syntax error: the switch is not closed.');
        body.push(this.statement());
      }
      cases.push({ test, body, loc: cloc });
    }
    this.expect('}');
    return { k: 'switch', disc, cases, loc };
  }

  private tryStatement(): Stmt {
    const loc = this.loc();
    this.expect('try');
    const block = this.blockBody();
    const handlers: { name: string; type: TypeRef | null; body: Stmt[]; loc: Loc }[] = [];
    while (this.is('catch')) {
      const hloc = this.loc();
      this.nextTok();
      this.expect('(');
      const name = this.ident('a name for the error').value;
      let type: TypeRef | null = null;
      if (this.eat(':')) type = this.typeRef();
      this.expect(')');
      handlers.push({ name, type, body: this.blockBody(), loc: hloc });
    }
    const finalizer = this.eat('finally') ? this.blockBody() : null;
    if (!handlers.length && !finalizer) this.fail('Syntax error: try needs a catch or a finally.');
    return { k: 'try', block, handlers, finalizer, loc };
  }

  // ------------------------------------------------------------ expressions

  expression(): Expr {
    const loc = this.loc();
    const first = this.assignment();
    if (!this.isPunct(',')) return first;
    const list = [first];
    while (this.eat(',')) list.push(this.assignment());
    return { k: 'seq', list, loc };
  }

  assignment(): Expr {
    const loc = this.loc();
    const left = this.conditional();
    const t = this.peek();
    if (t.kind === 'punct' && ASSIGN_OPS.has(t.value)) {
      if (!['id', 'dot', 'index', 'attr'].includes(left.k)) this.fail('Syntax error: the left side of an assignment must be a variable or a property.', t, 1050);
      this.nextTok();
      const value = this.assignment();
      return { k: 'assign', op: t.value, target: left, value, loc };
    }
    return left;
  }

  private conditional(): Expr {
    const loc = this.loc();
    const test = this.binary(1);
    if (!this.isPunct('?')) return test;
    this.nextTok();
    const save = this.noIn;
    this.noIn = false;
    const yes = this.assignment();
    this.noIn = save;
    this.expect(':');
    const no = this.assignment();
    return { k: 'cond', test, yes, no, loc };
  }

  private binOp(): string | null {
    const t = this.peek();
    if (t.kind === 'punct' && t.value in BIN_PREC) return t.value;
    if (t.kind === 'name' && (t.value === 'instanceof' || t.value === 'is' || t.value === 'as' || (t.value === 'in' && !this.noIn))) return t.value;
    return null;
  }

  private binary(minPrec: number): Expr {
    let left = this.unary();
    for (;;) {
      const op = this.binOp();
      if (!op) return left;
      const prec = BIN_PREC[op];
      if (prec < minPrec) return left;
      const t = this.nextTok();
      const right = this.binary(prec + 1);
      left = { k: 'bin', op, a: left, b: right, loc: { line: t.line, col: t.col } };
    }
  }

  private unary(): Expr {
    const t = this.peek();
    const loc = this.loc(t);
    if (t.kind === 'punct' && (t.value === '!' || t.value === '~' || t.value === '+' || t.value === '-')) {
      this.nextTok();
      return { k: 'unary', op: t.value, arg: this.unary(), loc };
    }
    if (t.kind === 'punct' && (t.value === '++' || t.value === '--')) {
      this.nextTok();
      const arg = this.unary();
      if (!['id', 'dot', 'index'].includes(arg.k)) this.fail(`Syntax error: ${t.value} needs a variable or a property.`, t);
      return { k: 'update', op: t.value as '++' | '--', prefix: true, arg, loc };
    }
    if (t.kind === 'name' && (t.value === 'typeof' || t.value === 'void' || t.value === 'delete')) {
      this.nextTok();
      return { k: 'unary', op: t.value, arg: this.unary(), loc };
    }
    return this.postfix();
  }

  private postfix(): Expr {
    const e = this.callMember(this.primary());
    const t = this.peek();
    if (t.kind === 'punct' && (t.value === '++' || t.value === '--') && !t.nl) {
      if (!['id', 'dot', 'index'].includes(e.k)) this.fail(`Syntax error: ${t.value} needs a variable or a property.`, t);
      this.nextTok();
      return { k: 'update', op: t.value as '++' | '--', prefix: false, arg: e, loc: e.loc };
    }
    return e;
  }

  private args(): Expr[] {
    this.expect('(');
    const out: Expr[] = [];
    const save = this.noIn;
    this.noIn = false;
    if (!this.isPunct(')')) {
      do out.push(this.assignment());
      while (this.eat(','));
    }
    this.noIn = save;
    this.expect(')');
    return out;
  }

  /** Member access, calls and indexing after a primary expression. */
  private callMember(e: Expr, allowCall = true): Expr {
    for (;;) {
      const t = this.peek();
      if (t.kind !== 'punct') return e;
      const loc = this.loc(t);
      switch (t.value) {
        case '.': {
          this.nextTok();
          if (this.eat('@')) {
            if (this.isPunct('[')) {
              this.nextTok();
              const computed = this.expression();
              this.expect(']');
              e = { k: 'attr', obj: e, name: null, computed, loc };
            } else e = { k: 'attr', obj: e, name: this.propName(), computed: null, loc };
            continue;
          }
          if (this.isPunct('(')) {
            this.nextTok();
            const test = this.expression();
            this.expect(')');
            e = { k: 'filter', obj: e, test, loc };
            continue;
          }
          const name = this.propName();
          if (this.eat('::')) {
            // ns::name — the namespace is ignored.
            e = { k: 'dot', obj: e, name: this.propName(), loc };
            continue;
          }
          e = { k: 'dot', obj: e, name, loc };
          continue;
        }
        case '.<': {
          this.nextTok();
          const type = this.typeRef();
          this.expectCloseAngle();
          e = { k: 'typeapp', base: e, type, loc };
          continue;
        }
        case '..': {
          this.nextTok();
          if (this.eat('@')) {
            e = { k: 'attr', obj: { k: 'desc', obj: e, name: '*', loc }, name: this.propName(), computed: null, loc };
            continue;
          }
          e = { k: 'desc', obj: e, name: this.isPunct('*') ? (this.nextTok(), '*') : this.propName(), loc };
          continue;
        }
        case '[': {
          this.nextTok();
          const save = this.noIn;
          this.noIn = false;
          const index = this.expression();
          this.noIn = save;
          this.expect(']');
          e = { k: 'index', obj: e, index, loc };
          continue;
        }
        case '(':
          if (!allowCall) return e;
          e = { k: 'call', callee: e, args: this.args(), loc };
          continue;
        case '::': {
          // ns::name at the start (flash_proxy::getProperty): keep the name.
          this.nextTok();
          const name = this.propName();
          e = { k: 'id', name, loc };
          continue;
        }
        default:
          return e;
      }
    }
  }

  private primary(): Expr {
    const t = this.peek();
    const loc = this.loc(t);
    switch (t.kind) {
      case 'num':
        this.nextTok();
        return { k: 'num', value: t.num!, loc };
      case 'str':
        this.nextTok();
        return { k: 'str', value: t.value, loc };
      case 'regex':
        this.nextTok();
        return { k: 'regex', pattern: t.value, flags: t.flags ?? '', loc };
      case 'eof':
        this.fail('Syntax error: the code ends where a value was expected.', t);
    }
    if (t.kind === 'punct') {
      switch (t.value) {
        case '(': {
          this.nextTok();
          const save = this.noIn;
          this.noIn = false;
          const e = this.expression();
          this.noIn = save;
          this.expect(')');
          return e;
        }
        case '[': {
          this.nextTok();
          const items: (Expr | null)[] = [];
          while (!this.isPunct(']')) {
            if (this.isPunct(',')) {
              this.nextTok();
              items.push(null);
              continue;
            }
            items.push(this.assignment());
            if (!this.isPunct(']')) this.expect(',', '“,” or “]”');
          }
          this.expect(']');
          return { k: 'array', items, loc };
        }
        case '{': {
          this.nextTok();
          const props: { key: string; computed: Expr | null; value: Expr }[] = [];
          while (!this.isPunct('}')) {
            const kt = this.nextTok();
            let key: string;
            if (kt.kind === 'name' || kt.kind === 'str') key = kt.value;
            else if (kt.kind === 'num') key = String(kt.num);
            else this.fail(`Syntax error: expecting a property name in the object before ${this.describe(kt)}.`, kt);
            this.expect(':');
            props.push({ key, computed: null, value: this.assignment() });
            if (!this.isPunct('}')) this.expect(',', '“,” or “}”');
          }
          this.expect('}');
          return { k: 'object', props, loc };
        }
        case '<':
          this.fail('XML literals are not supported: use new XML("<…>") or JSON.', t, 1093);
          break;
        case '@':
          this.fail('E4X attribute filters (@name) are only supported after a dot (xml.@name).', t, 1093);
      }
      this.fail(`Syntax error: ${this.describe(t)} is not expected here.`, t);
    }
    // Names and keywords
    switch (t.value) {
      case 'true':
      case 'false':
        this.nextTok();
        return { k: 'bool', value: t.value === 'true', loc };
      case 'null':
        this.nextTok();
        return { k: 'null', loc };
      case 'this':
        this.nextTok();
        return { k: 'this', loc };
      case 'super':
        this.nextTok();
        if (!this.isPunct('.') && !this.isPunct('(')) this.fail('Syntax error: super must be followed by “.” or “(”.', t);
        return { k: 'super', loc };
      case 'function': {
        this.nextTok();
        let name: string | null = null;
        if (this.peek().kind === 'name' && !this.isPunct('(')) name = this.ident('a function name').value;
        return { k: 'func', f: this.functionRest(name, loc), loc };
      }
      case 'new':
        return this.newExpr();
    }
    if (t.value === 'undefined') {
      this.nextTok();
      return { k: 'undef', loc };
    }
    const id = this.ident('a value');
    return { k: 'id', name: id.value, loc };
  }

  private newExpr(): Expr {
    const t = this.nextTok();
    const loc = this.loc(t);
    // new <int>[1, 2, 3]
    if (this.isPunct('<')) {
      this.nextTok();
      const type = this.typeRef();
      this.expectCloseAngle();
      const arr = this.primary();
      if (arr.k !== 'array') this.fail('Syntax error: a vector literal needs […] after new <Type>.');
      return { k: 'vector', type, items: arr.items.map((x) => x ?? ({ k: 'undef', loc } as Expr)), loc };
    }
    let callee: Expr;
    if (this.is('new')) callee = this.newExpr();
    else if (this.isPunct('(')) {
      this.nextTok();
      callee = this.expression();
      this.expect(')');
    } else if (this.is('function')) callee = this.primary();
    else {
      const id = this.peek();
      if (id.kind !== 'name') this.fail(`Syntax error: expecting a class after new, not ${this.describe(id)}.`, id);
      this.nextTok();
      callee = { k: 'id', name: id.value, loc: this.loc(id) };
    }
    callee = this.callMember(callee, false);
    const args = this.isPunct('(') ? this.args() : [];
    return { k: 'new', callee, args, loc };
  }
}

/** Parses a .as file or a frame script; throws SyntaxErr. */
export function parse(src: string, file = ''): Program {
  return new Parser(src, file).parseProgram();
}

export type { Definition };
