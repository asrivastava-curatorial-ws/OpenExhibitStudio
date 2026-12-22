// The ActionScript 3 syntax tree the parser builds and the compiler turns into JavaScript.

export interface Loc {
  line: number;
  col: number;
}

/** A type as written: '*', 'void', 'int', 'flash.display.Sprite', or Vector.<T> (with `arg`). */
export interface TypeRef {
  name: string;
  arg?: TypeRef;
  loc: Loc;
}

export interface Param {
  name: string;
  type: TypeRef | null;
  init: Expr | null;
  loc: Loc;
}

export interface Func {
  name: string | null;
  params: Param[];
  rest: Param | null;
  ret: TypeRef | null;
  body: Stmt[];
  loc: Loc;
  /** Last line of the body (closing brace). */
  endLine: number;
}

export type Expr =
  | { k: 'id'; name: string; loc: Loc }
  | { k: 'num'; value: number; loc: Loc }
  | { k: 'str'; value: string; loc: Loc }
  | { k: 'bool'; value: boolean; loc: Loc }
  | { k: 'null'; loc: Loc }
  | { k: 'undef'; loc: Loc }
  | { k: 'this'; loc: Loc }
  | { k: 'super'; loc: Loc }
  | { k: 'regex'; pattern: string; flags: string; loc: Loc }
  | { k: 'array'; items: (Expr | null)[]; loc: Loc }
  | { k: 'vector'; type: TypeRef; items: Expr[]; loc: Loc }
  | { k: 'object'; props: { key: string; computed: Expr | null; value: Expr }[]; loc: Loc }
  | { k: 'func'; f: Func; loc: Loc }
  | { k: 'unary'; op: string; arg: Expr; loc: Loc }
  | { k: 'update'; op: '++' | '--'; prefix: boolean; arg: Expr; loc: Loc }
  | { k: 'bin'; op: string; a: Expr; b: Expr; loc: Loc }
  | { k: 'assign'; op: string; target: Expr; value: Expr; loc: Loc }
  | { k: 'cond'; test: Expr; yes: Expr; no: Expr; loc: Loc }
  | { k: 'call'; callee: Expr; args: Expr[]; loc: Loc }
  | { k: 'new'; callee: Expr; args: Expr[]; loc: Loc }
  | { k: 'dot'; obj: Expr; name: string; loc: Loc }
  | { k: 'index'; obj: Expr; index: Expr; loc: Loc }
  /** Vector.<T> used as a value (new Vector.<int>(), Vector.<int>(array)). */
  | { k: 'typeapp'; base: Expr; type: TypeRef; loc: Loc }
  | { k: 'seq'; list: Expr[]; loc: Loc }
  /** E4X: x.@name, x.@[expr], x..name, x.(filter). */
  | { k: 'attr'; obj: Expr; name: string | null; computed: Expr | null; loc: Loc }
  | { k: 'desc'; obj: Expr; name: string; loc: Loc }
  | { k: 'filter'; obj: Expr; test: Expr; loc: Loc };

export interface VarDecl {
  name: string;
  type: TypeRef | null;
  init: Expr | null;
  loc: Loc;
}

export type Stmt =
  | { k: 'var'; isConst: boolean; decls: VarDecl[]; loc: Loc }
  | { k: 'function'; f: Func; loc: Loc }
  | { k: 'expr'; e: Expr; loc: Loc }
  | { k: 'block'; body: Stmt[]; loc: Loc }
  | { k: 'if'; test: Expr; yes: Stmt; no: Stmt | null; loc: Loc }
  | { k: 'for'; init: Stmt | null; test: Expr | null; update: Expr | null; body: Stmt; loc: Loc }
  | { k: 'forin'; each: boolean; left: { decl: VarDecl | null; target: Expr | null }; right: Expr; body: Stmt; loc: Loc }
  | { k: 'while'; test: Expr; body: Stmt; loc: Loc }
  | { k: 'do'; body: Stmt; test: Expr; loc: Loc }
  | { k: 'switch'; disc: Expr; cases: { test: Expr | null; body: Stmt[]; loc: Loc }[]; loc: Loc }
  | { k: 'break'; label: string | null; loc: Loc }
  | { k: 'continue'; label: string | null; loc: Loc }
  | { k: 'return'; arg: Expr | null; loc: Loc }
  | { k: 'throw'; arg: Expr; loc: Loc }
  | { k: 'try'; block: Stmt[]; handlers: { name: string; type: TypeRef | null; body: Stmt[]; loc: Loc }[]; finalizer: Stmt[] | null; loc: Loc }
  | { k: 'label'; label: string; body: Stmt; loc: Loc }
  | { k: 'empty'; loc: Loc }
  | { k: 'with'; obj: Expr; body: Stmt; loc: Loc }
  /** import a.b.C; import a.b.*; (also allowed inside functions and frame scripts). */
  | { k: 'import'; name: string; loc: Loc }
  /** use namespace, default xml namespace, include: kept so they can be ignored with a note. */
  | { k: 'ignored'; what: string; loc: Loc };

export interface Field {
  kind: 'field';
  name: string;
  type: TypeRef | null;
  init: Expr | null;
  isStatic: boolean;
  isConst: boolean;
  access: string;
  loc: Loc;
}

export interface Method {
  kind: 'method';
  name: string;
  accessor: 'get' | 'set' | null;
  isStatic: boolean;
  override: boolean;
  access: string;
  f: Func;
  loc: Loc;
}

export interface ClassDecl {
  kind: 'class';
  name: string;
  pkg: string;
  /** public / internal; dynamic; final. */
  attrs: string[];
  ext: TypeRef | null;
  impl: TypeRef[];
  fields: Field[];
  methods: Method[];
  /** Statements in the class body (run once when the class is set up). */
  statics: Stmt[];
  imports: string[];
  loc: Loc;
  file: string;
}

export interface InterfaceDecl {
  kind: 'interface';
  name: string;
  pkg: string;
  ext: TypeRef[];
  methods: { name: string; accessor: 'get' | 'set' | null; loc: Loc }[];
  imports: string[];
  loc: Loc;
  file: string;
}

/** A package-level function or variable (a .as file can hold one instead of a class). */
export interface PackageDef {
  kind: 'pkgfunc' | 'pkgvar';
  name: string;
  pkg: string;
  f?: Func;
  decl?: VarDecl;
  isConst?: boolean;
  imports: string[];
  loc: Loc;
  file: string;
}

export type Definition = ClassDecl | InterfaceDecl | PackageDef;

/** A parsed source: package definitions (a .as file) or plain statements (a frame script). */
export interface Program {
  defs: Definition[];
  /** Statements outside any package (frame scripts; helper classes after the package in a .as file go to defs). */
  body: Stmt[];
  imports: string[];
}
