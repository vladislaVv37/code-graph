import ts from "typescript"
import { byCode } from "../graph/index.js"
import type { GraphNode, NodeKind } from "../model.js"
import { classSignature, functionSignature, isStaticMember, leadingDoc } from "./describe.js"
import { cutRange, hashOwnText, ownText, type Range } from "./ownText.js"
import type { ProgramBundle } from "./program.js"
import type { ScannedFile } from "./scan.js"

export interface NodeTable {
  nodes: GraphNode[]
  signatureOf(node: GraphNode): ts.SignatureDeclaration | undefined
  byDeclaration(decl: ts.Node): GraphNode | undefined    // declaration of a function, method, class or wrapper binding → node
  enclosing(node: ts.Node): GraphNode                    // nearest enclosing node; at the top level, the module node
  moduleOf(file: string): GraphNode
  claimCallbacks(): void                          // after route detectors have chosen their handler ids
  callbacks: ReadonlySet<ts.FunctionExpression>    // free named callbacks passed to other code
  claimAnonymous(fn: ts.FunctionExpression | ts.ArrowFunction, name: string): GraphNode
  /**
   * Computes the hashes a claim left open (the claimed node's and its outer node's, `""` until then). Called once
   * after the last claim: an outer node computed again at every claim would cost the square of the claims in a file.
   */
  finishHashes(): void
}

type AnonymousFunction = ts.ArrowFunction | ts.FunctionExpression

/** A call recognised as a wrapper: `memo(…)`, `React.memo(…)`, `connect(a)(B)`. */
export interface WrapperCall {
  call: ts.CallExpression            // the outer call
  fn: AnonymousFunction | undefined  // first function expression among the arguments, outer call first, nested calls entered
  refs: ts.Expression[]              // identifiers and property accesses among the same arguments, in scan order
}

const isAnonymousFunction = (n: ts.Node): n is AnonymousFunction => ts.isArrowFunction(n) || ts.isFunctionExpression(n)

/** Parentheses, `as`, `satisfies`, `!` and `<T>`: wrappers that do not change which value an expression is. */
export const isOuterExpression = (n: ts.Node): n is ts.ParenthesizedExpression | ts.AsExpression | ts.SatisfiesExpression
  | ts.NonNullExpression | ts.TypeAssertion =>
  ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)
  || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n)

/** Drops parentheses, `as`, `satisfies`, `!` and `<T>` around an expression. */
export function skipOuter(e: ts.Expression): ts.Expression {
  while (isOuterExpression(e)) e = e.expression
  return e
}

/** `require(…)` with any argument. */
export const isRequireCall = (e: ts.Node): e is ts.CallExpression =>
  ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "require"

const isLiteralKey = (e: ts.Expression): e is ts.StringLiteralLike | ts.NumericLiteral =>
  ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)

/** `a.b["c"]` → root `a`, members ["b", "c"]; the root may also be a `require(…)` call. Undefined for other shapes. */
export function memberChain(callee: ts.Expression): { root: ts.Identifier | ts.CallExpression; members: string[] } | undefined {
  let e = skipOuter(callee)
  const members: string[] = []
  for (;;) {
    if (ts.isPropertyAccessExpression(e)) members.unshift(e.name.text)
    else if (ts.isElementAccessExpression(e) && isLiteralKey(skipOuter(e.argumentExpression))) {
      members.unshift((skipOuter(e.argumentExpression) as ts.StringLiteralLike | ts.NumericLiteral).text)
    } else break
    e = skipOuter(e.expression)
  }
  return ts.isIdentifier(e) || isRequireCall(e) ? { root: e, members } : undefined
}

/** A name bound by an import or by `require(…)`. */
export interface ImportBinding {
  specifier: ts.StringLiteralLike | undefined   // module path as written; undefined for `require(expr)` and `import x = A.B`
  path: string[]   // names from the module to the binding: ["memo"] for `import { memo }`, [] for default, namespace and plain require
}

/** A named property of the module namespace in `const { run: start } = await import("./lib")`. */
export function awaitedImportBinding(d: ts.Declaration) {
  if (!ts.isBindingElement(d) || d.dotDotDotToken || !ts.isIdentifier(d.name) || !ts.isObjectBindingPattern(d.parent)) return
  const variable = d.parent.parent
  if (!ts.isVariableDeclaration(variable) || !variable.initializer) return
  const source = skipOuter(variable.initializer)
  if (!ts.isAwaitExpression(source)) return
  const call = skipOuter(source.expression)
  if (!ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword) return
  const specifier = call.arguments[0]
  const name = propertyNameText(d.propertyName ?? d.name)
  if (name && specifier && ts.isStringLiteralLike(specifier)) return { source, specifier, name }
}

/** Static imports and `require(…)` bindings for CommonJS lookup. An awaited import uses the namespace type. */
export function importBindingOfDeclaration(d: ts.Declaration): ImportBinding | undefined {
  const specifierOf = (decl: ts.ImportDeclaration | ts.JSDocImportTag) => ts.isStringLiteralLike(decl.moduleSpecifier) ? decl.moduleSpecifier : undefined
  if (ts.isImportSpecifier(d)) return { specifier: specifierOf(d.parent.parent.parent), path: [(d.propertyName ?? d.name).text] }
  if (ts.isImportClause(d)) return { specifier: specifierOf(d.parent), path: [] }
  if (ts.isNamespaceImport(d)) return { specifier: specifierOf(d.parent.parent), path: [] }
  if (ts.isImportEqualsDeclaration(d)) {
    const ref = d.moduleReference
    return { specifier: ts.isExternalModuleReference(ref) && ts.isStringLiteralLike(ref.expression) ? ref.expression : undefined, path: [] }
  }
  const path: string[] = []
  let binding: ts.Node = d
  while (ts.isBindingElement(binding)) {
    const pattern: ts.BindingPattern = binding.parent
    path.unshift(ts.isArrayBindingPattern(pattern) ? String(pattern.elements.indexOf(binding))
      : propertyNameText(binding.propertyName) ?? (ts.isIdentifier(binding.name) ? binding.name.text : "[]"))
    binding = pattern.parent
  }
  if (!ts.isVariableDeclaration(binding) || !binding.initializer) return undefined
  let init = skipOuter(binding.initializer)
  while (ts.isPropertyAccessExpression(init)) {
    path.unshift(init.name.text)
    init = skipOuter(init.expression)
  }
  if (!isRequireCall(init)) return undefined
  const arg = init.arguments[0]
  return { specifier: arg && ts.isStringLiteralLike(arg) ? arg : undefined, path }
}

/**
 * The import or `require(…)` that binds the identifier (`import { x } from "m"`, `const x = require("m")`,
 * `const { x } = require("m")`, `const x = require("m").a`, `const { x } = await import("m")`).
 */
export function importBindingOf(id: ts.Identifier, checker: ts.TypeChecker): ImportBinding | undefined {
  for (const d of checker.getSymbolAtLocation(id)?.declarations ?? []) {
    const awaited = awaitedImportBinding(d)
    if (awaited) return { specifier: awaited.specifier, path: [awaited.name] }
    const binding = importBindingOfDeclaration(d)
    if (binding) return binding
  }
  return undefined
}

/** Callee of a wrapper: an identifier, a property of an imported module, or the result of another such call. */
function isWrapperCallee(callee: ts.Expression, checker: ts.TypeChecker): boolean {
  const e = skipOuter(callee)
  if (ts.isIdentifier(e)) return true
  if (ts.isCallExpression(e)) return isWrapperCallee(e.expression, checker)
  if (ts.isPropertyAccessExpression(e)) {
    let root = skipOuter(e.expression)
    while (ts.isPropertyAccessExpression(root)) root = skipOuter(root.expression)
    return ts.isIdentifier(root) && importBindingOf(root, checker) !== undefined
  }
  return false
}

/**
 * Unknown types (`any`, `unknown`, unresolved imports) may be callable. A known type must have a call signature or a
 * construct signature; a union, a member that has one. React's `ComponentType` is such a union (a class or a function)
 * and `ComponentClass` has only a construct signature: both are components to render, not plain values.
 */
function mayBeCallable(type: ts.Type, checker: ts.TypeChecker): boolean {
  const unknown = ts.TypeFlags.Any | ts.TypeFlags.Unknown
  if (type.flags & unknown) return true
  const value = checker.getNonNullableType(type)
  if (value.flags & unknown) return true
  const members = value.isUnion() ? value.types : [value]
  return members.some((t) => t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0)
}

/**
 * The one place that recognises a wrapper call: a function wrapped in a call and bound to a name (`memo(() => …)`).
 * `expr` is the value bound by a binding, or any expression to test (for example a route handler argument).
 * Checks the callee shape and the type rule; the binding position is the caller's business (see wrapperBindingValue).
 * Returns undefined when `expr` is not a wrapper call.
 */
export function matchWrapperCall(expr: ts.Expression, checker: ts.TypeChecker): WrapperCall | undefined {
  const call = skipOuter(expr)
  if (!ts.isCallExpression(call) || !isWrapperCallee(call.expression, checker)) return undefined
  if (!mayBeCallable(checker.getTypeAtLocation(call), checker)) return undefined
  return { call, ...wrapperArguments(call) }
}

/**
 * The argument scan of a wrapper call, without the callee and type checks of matchWrapperCall: arguments left to
 * right, outer call first, nested calls (arguments and a called callee) entered. `fn` is the first function
 * expression found, `refs` the identifiers and property accesses in scan order.
 */
export function wrapperArguments(call: ts.CallExpression): Omit<WrapperCall, "call"> {
  let fn: AnonymousFunction | undefined
  const refs: ts.Expression[] = []
  const scan = (c: ts.CallExpression): void => {
    for (const a of c.arguments) {
      const arg = skipOuter(a)
      if (isAnonymousFunction(arg)) fn ??= arg
      else if (ts.isCallExpression(arg)) scan(arg)
      else if (ts.isIdentifier(arg) || ts.isPropertyAccessExpression(arg)) refs.push(arg)
    }
    const callee = skipOuter(c.expression)
    if (ts.isCallExpression(callee)) scan(callee)
  }
  scan(call)
  return { fn, refs }
}

/** Text of a property name usable in a node name; undefined for computed names that are not literals. */
export function propertyNameText(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined
  if (ts.isComputedPropertyName(name)) {
    const e = skipOuter(name.expression)
    return ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) ? e.text || undefined : undefined
  }
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text || undefined
  }
  return undefined
}

/** `a.b["c"]` → ["a", "b", "c"]; `this.x` → ["this", "x"]; anything else → undefined. */
function propertyChain(e: ts.Expression): string[] | undefined {
  e = skipOuter(e)
  if (ts.isIdentifier(e)) return e.text ? [e.text] : undefined
  if (e.kind === ts.SyntaxKind.ThisKeyword) return ["this"]
  if (ts.isPropertyAccessExpression(e)) {
    const base = propertyChain(e.expression)
    return base && e.name.text ? [...base, e.name.text] : undefined
  }
  if (ts.isElementAccessExpression(e)) {
    const arg = skipOuter(e.argumentExpression)
    const base = propertyChain(e.expression)
    return base && (ts.isStringLiteralLike(arg) || ts.isNumericLiteral(arg)) && arg.text ? [...base, arg.text] : undefined
  }
  return undefined
}

interface AssignmentTarget {
  name: string            // left side without `exports.`, `module.exports.`, `this.`
  short: string           // last part of name
  isExports: boolean      // `exports.x`, `module.exports.x` or `module.exports`
  member: boolean         // accessed through an object, including one exported by the module
  isModuleExports: boolean // exactly `module.exports`
}

/** Names the left side of `left = …` when it is a property; plain variables are not handled here. */
function assignmentTarget(left: ts.Expression): AssignmentTarget | undefined {
  const chain = propertyChain(left)
  if (!chain || chain.length < 2) return undefined
  let parts = chain
  let isExports = false
  if (chain[0] === "module" && chain[1] === "exports") {
    isExports = true
    if (chain.length === 2) return { name: "module.exports", short: "module.exports", isExports, isModuleExports: true, member: false }
    parts = chain.slice(2)
  } else if (chain[0] === "exports") {
    isExports = true
    parts = chain.slice(1)
  } else if (chain[0] === "this") {
    parts = chain.slice(1)
  }
  // Count actual property accesses. exports["a.b"] is a direct export, exports.a.b is a method on a.
  return { name: parts.join("."), short: parts[parts.length - 1], isExports, isModuleExports: false, member: !isExports || parts.length > 1 }
}

/** True for the left side of an export assignment: `module.exports`, `module.exports.x`, `exports.x`. */
export const isExportsTarget = (left: ts.Expression): boolean => assignmentTarget(left)?.isExports ?? false

/** The highest expression around `n` that only adds parentheses, `as`, `satisfies`, `!` or `<T>`. */
export function outermost(n: ts.Node): ts.Node {
  while (isOuterExpression(n.parent)) n = n.parent
  return n
}

/** An object literal that lists a module's exports: `module.exports = { f }`, `export default { f }`, and literals nested in one. */
export function isExportList(lit: ts.ObjectLiteralExpression): boolean {
  const top = outermost(lit)
  const p = top.parent
  if (ts.isExportAssignment(p)) return true
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === top) return isExportsTarget(p.left)
  return ts.isPropertyAssignment(p) && p.initializer === top && ts.isObjectLiteralExpression(p.parent) && isExportList(p.parent)
}

/**
 * The module's own export object: `module.exports = { … }`, `export default { … }`, `export = { … }`. Unlike
 * isExportList, a literal nested in one is not: its functions are still called through that inner object.
 */
function isModuleExportObject(lit: ts.ObjectLiteralExpression): boolean {
  const top = outermost(lit)
  const p = top.parent
  if (ts.isExportAssignment(p)) return true
  return ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === top
    && (assignmentTarget(p.left)?.isModuleExports ?? false)
}

/**
 * The one place that says where a wrapper binding may stand: a top-level variable, a top-level
 * `exports.x = …` or `module.exports = …`, `export default …` and `export =`, a class field.
 * `decl` is a declaration as `NodeTable.byDeclaration` takes it (the left side of `exports.x = …` is accepted too).
 * Returns the bound value without outer expressions, or undefined when `decl` is not in such a position.
 */
export function wrapperBindingValue(decl: ts.Node): ts.Expression | undefined {
  if (ts.isVariableDeclaration(decl)) {
    const statement = decl.parent.parent
    const topLevel = ts.isIdentifier(decl.name) && ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent)
    return topLevel && decl.initializer ? skipOuter(decl.initializer) : undefined
  }
  const assignment = ts.isBinaryExpression(decl) ? decl
    : decl.parent && ts.isBinaryExpression(decl.parent) && decl.parent.left === decl ? decl.parent : undefined
  if (assignment) {
    const allowed = assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken && isExportsTarget(assignment.left)
      && ts.isExpressionStatement(assignment.parent) && ts.isSourceFile(assignment.parent.parent)
    return allowed ? skipOuter(assignment.right) : undefined
  }
  if (ts.isExportAssignment(decl)) return skipOuter(decl.expression)
  if (ts.isPropertyDeclaration(decl) && ts.isClassLike(decl.parent)) return decl.initializer && skipOuter(decl.initializer)
  return undefined
}

/**
 * The module symbol of a file. For a `.js` file that is CommonJS only (`exports.x = …` without `import`/`export`
 * and without a `.cjs` extension) `getSymbolAtLocation` gives nothing, while the binder has made the symbol.
 */
export function moduleSymbolOf(sf: ts.SourceFile, checker: ts.TypeChecker): ts.Symbol | undefined {
  return checker.getSymbolAtLocation(sf) ?? (sf as ts.SourceFile & { symbol?: ts.Symbol }).symbol
}

/** An alias can lead to a concrete function through an erased import or re-export. Inspect every hop. */
export function isTypeOnlyAlias(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return false
  const seen = new Set<ts.Symbol>()
  let current: ts.Symbol | undefined = symbol
  while (current && (current.flags & ts.SymbolFlags.Alias) && !seen.has(current)) {
    if (current.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return true
    seen.add(current)
    current = checker.getImmediateAliasedSymbol(current)
  }
  return false
}

/**
 * A top-level statement that only links the file to other modules: an import, an `export … from`/`export { … }`, an
 * `import x = …`, or a variable statement whose every declaration is `require(…)` or a property chain on it. It is
 * not part of the module's own text, so a file whose import lines alone changed has no changed node.
 */
function isLinkStatement(s: ts.Statement): boolean {
  if (ts.isImportDeclaration(s) || ts.isExportDeclaration(s) || ts.isImportEqualsDeclaration(s)) return true
  if (!ts.isVariableStatement(s)) return false
  return s.declarationList.declarations.every((d) => {
    if (!d.initializer) return false
    const chain = memberChain(d.initializer)   // also drops parentheses and `as` around the value
    return chain !== undefined && isRequireCall(chain.root)
  })
}

const isLiteralText = (n: ts.Node) => ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n)
  || ts.isTemplateTail(n) || ts.isRegularExpressionLiteral(n) || ts.isJsxText(n)

const hasDefaultModifier = (n: ts.Node) =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)

interface Entry {
  node: GraphNode
  fn?: ts.SignatureDeclaration
  own: string             // name without the prefix given by the enclosing node
  sf: ts.SourceFile
  rank: number            // position of the file in the ordered file list
  pos: number             // where the leading trivia begins (the end of the token before); 0 for a module
  start: number
  end: number
  exportKeys: ts.Node[]   // declarations whose export makes this node exported
  parent?: Entry
}

interface NodeSpec {
  own: string             // name without the prefix given by the enclosing node
  short: string           // name part shown in the signature
  kind: NodeKind
  range: ts.Node
  keys: ts.Node[]         // declarations that byDeclaration maps to this node
  exportKeys?: ts.Node[]  // further declarations whose export makes the node exported (object literal bindings)
  fn?: ts.SignatureDeclaration
  isStatic?: boolean
  cls?: ts.ClassLikeDeclaration
  member?: boolean        // a function written as a property of an object (GraphNode.member)
}

interface LiteralName {
  name: string            // "" when members are named by their key alone
  keys: ts.Node[]         // bindings of the literal, for `exported`
}

export function collectNodes(bundle: ProgramBundle, files: ScannedFile[]): NodeTable {
  const { checker } = bundle
  const ordered = [...files].sort((a, b) => byCode(a.path, b.path))
  const nodes: GraphNode[] = []
  const entries = new Map<GraphNode, Entry>()
  const entriesOf = new Map<string, Entry[]>()
  const owners = new Map<ts.Node, GraphNode>()        // ts node whose subtree belongs to the graph node
  const declarations = new Map<ts.Node, GraphNode>()
  const functions = new Map<ts.Node, GraphNode>()     // function-like ts node → node whose code it is
  const pendingCallbacks = new Set<ts.FunctionExpression>()
  const callbacks = new Set<ts.FunctionExpression>()
  const classes = new Map<ts.Node, GraphNode>()
  const modules = new Map<string, GraphNode>()
  const fileOf = new Map<ts.SourceFile, { path: string; rank: number }>()
  const taken = new Map<string, Set<string>>()
  const literalNames = new Map<ts.ObjectLiteralExpression, LiteralName | null>()
  const literalsOf = new Map<string, Range[]>()       // file → ranges of its literals, sorted: ownText leaves them as written
  const linksOf = new Map<string, Range[]>()          // file → cuts of its link statements (see isLinkStatement)

  const uniqueName = (file: string, name: string) => {
    const used = taken.get(file)!
    let unique = name
    for (let k = 2; used.has(unique); k++) unique = `${name}~${k}`
    used.add(unique)
    return unique
  }
  const lineAt = (sf: ts.SourceFile, pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1

  const moduleOf = (file: string): GraphNode => {
    const m = modules.get(file)
    if (!m) throw new Error(`File is not in the graph: ${file}`)
    return m
  }
  const enclosing = (node: ts.Node): GraphNode => {
    for (let cur: ts.Node | undefined = node; cur; cur = cur.parent) {
      const owner = owners.get(cur)
      if (owner) return owner
    }
    const file = fileOf.get(node.getSourceFile())
    if (!file) throw new Error(`Node is not in a project file: ${node.getSourceFile().fileName}`)
    return moduleOf(file.path)
  }

  const createEntry = (sf: ts.SourceFile, name: string, parent: GraphNode | undefined, spec: NodeSpec): GraphNode => {
    const file = fileOf.get(sf)!
    const start = spec.range.getStart(sf)
    const end = spec.range.end
    const doc = leadingDoc(sf, spec.range)
    const node: GraphNode = {
      id: `${file.path}#${name}`,
      kind: spec.kind,
      name,
      ...(spec.fn && ts.isFunctionExpression(spec.fn) && spec.fn.name && spec.fn.name.text !== spec.short
        ? { declaredName: spec.fn.name.text } : {}),
      file: file.path,
      startLine: lineAt(sf, start),
      endLine: lineAt(sf, end),
      ...(parent ? { parent: parent.id } : {}),
      exported: false,
      signature: spec.cls ? classSignature(spec.short) : functionSignature(sf, spec.short, spec.fn!, spec.isStatic),
      ...(doc !== undefined ? { doc } : {}),
      hash: "",
      externalCalls: [],
      dynamicCalls: 0,
      ...(spec.member ? { member: true as const } : {}),
    }
    const entry: Entry = {
      node, fn: spec.fn, own: spec.own, sf, rank: file.rank, pos: spec.range.pos, start, end,
      exportKeys: [...spec.keys, ...(spec.exportKeys ?? [])],
      parent: parent && entries.get(parent),
    }
    entries.set(node, entry)
    owners.set(spec.range, node)
    for (const k of spec.keys) declarations.set(k, node)
    if (spec.fn) functions.set(spec.fn, node)
    if (spec.cls) classes.set(spec.cls, node)
    return node
  }

  /** A declared node: its name gets the prefix of the enclosing node, `module` gives none. */
  const add = (sf: ts.SourceFile, spec: NodeSpec): void => {
    const outer = enclosing(spec.range.parent)
    const prefix = outer.kind === "module" ? undefined : outer
    const name = uniqueName(fileOf.get(sf)!.path, prefix ? `${prefix.name}.${spec.own}` : spec.own)
    const node = createEntry(sf, name, prefix, spec)
    entriesOf.get(node.file)!.push(entries.get(node)!)
  }

  const addClass = (sf: ts.SourceFile, own: string, range: ts.Node, cls: ts.ClassLikeDeclaration, keys: ts.Node[]) =>
    add(sf, { own, short: own, kind: "class", range, cls, keys: [...keys, cls, ...cls.members.filter(ts.isConstructorDeclaration)] })

  /** Value bound to a name: a function, a class expression, or (where allowed) a wrapper call. `member`: the name is a property of an object. */
  const bindValue = (sf: ts.SourceFile, own: string, short: string, range: ts.Node, keys: ts.Node[],
    value: ts.Expression, wrapperAllowed: boolean, member = false): void => {
    if (isAnonymousFunction(value)) add(sf, { own, short, kind: "function", range, keys: [...keys, value], fn: value, member })
    else if (ts.isClassExpression(value)) addClass(sf, own, range, value, keys)
    else if (wrapperAllowed && ts.isCallExpression(value)) {
      const fn = matchWrapperCall(value, checker)?.fn
      if (fn) add(sf, { own, short, kind: "function", range, keys: [...keys, fn], fn, member })
    }
  }

  /** Name of an object literal whose functions are nodes; null when the literal is unnamed (its functions are callbacks). */
  const literalName = (lit: ts.ObjectLiteralExpression): LiteralName | null => {
    if (literalNames.has(lit)) return literalNames.get(lit)!
    let child: ts.Node = lit
    let p = lit.parent
    while (isOuterExpression(p)) {
      child = p
      p = p.parent
    }
    let result: LiteralName | null = null
    if (ts.isVariableDeclaration(p) && p.initializer === child && ts.isIdentifier(p.name)) {
      result = { name: p.name.text, keys: [p] }
    } else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === child) {
      const target = assignmentTarget(p.left)
      const left = skipOuter(p.left)
      if (target) result = { name: target.isModuleExports ? "" : target.name, keys: [p, p.left] }
      // `x = { … }` names the literal like `const x = { … }`; its export follows the variable's declarations
      else if (ts.isIdentifier(left) && left.text) {
        result = { name: left.text, keys: [p, ...checker.getSymbolAtLocation(left)?.declarations ?? []] }
      }
    } else if (ts.isExportAssignment(p)) {
      result = { name: p.isExportEquals ? "" : "default", keys: [p] }
    } else if (ts.isPropertyAssignment(p) && p.initializer === child && ts.isObjectLiteralExpression(p.parent)) {
      const outer = literalName(p.parent)
      const key = propertyNameText(p.name)
      if (outer && key) result = { name: outer.name ? `${outer.name}.${key}` : key, keys: [...outer.keys, p] }
    } else if (ts.isPropertyDeclaration(p) && p.initializer === child && classes.has(p.parent)) {
      const key = propertyNameText(p.name)
      if (key) result = { name: key, keys: [p] }
    } else if (ts.isReturnStatement(p)) {
      const fn = ts.findAncestor(p, ts.isFunctionLike)
      if (fn && functions.has(fn)) result = { name: "", keys: [] }
    } else if (ts.isArrowFunction(p) && p.body === child && functions.has(p)) {
      result = { name: "", keys: [] }
    }
    literalNames.set(lit, result)
    return result
  }

  const addLiteralMember = (sf: ts.SourceFile, lit: ts.ObjectLiteralExpression, key: string, member: ts.Node,
    fn: ts.SignatureDeclaration): void => {
    const owner = literalName(lit)
    if (!owner) return
    add(sf, {
      own: owner.name ? `${owner.name}.${key}` : key, short: key, kind: "function", range: member,
      keys: member === fn ? [member] : [member, fn], exportKeys: owner.keys, fn, member: !isModuleExportObject(lit),
    })
  }

  const inspect = (sf: ts.SourceFile, n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n)) {
      const own = n.name ? n.name.text : hasDefaultModifier(n) ? "default" : ""
      if (n.body && own) add(sf, { own, short: own, kind: "function", range: n, keys: [n], fn: n })
    } else if (ts.isFunctionExpression(n) && n.name && !functions.has(n)) {
      // Route detectors get first choice of identity. Other callbacks use their source names.
      const p = outermost(n).parent
      if (ts.isCallExpression(p) || ts.isNewExpression(p) || ts.isPropertyAssignment(p) || ts.isArrayLiteralExpression(p)) pendingCallbacks.add(n)
    } else if (ts.isClassDeclaration(n)) {
      const own = n.name ? n.name.text : hasDefaultModifier(n) ? "default" : ""
      if (own) addClass(sf, own, n, n, [n])
    } else if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      const key = propertyNameText(n.name)
      if (!n.body || !key) return
      if (ts.isObjectLiteralExpression(n.parent)) addLiteralMember(sf, n.parent, key, n, n)
      else if (classes.has(n.parent)) {
        add(sf, { own: key, short: key, kind: "method", range: n, keys: [n], fn: n, isStatic: isStaticMember(n) })
      }
    } else if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent)) {
      const key = propertyNameText(n.name)
      const value = skipOuter(n.initializer)
      if (key && isAnonymousFunction(value)) addLiteralMember(sf, n.parent, key, n, value)
    } else if (ts.isPropertyDeclaration(n) && classes.has(n.parent)) {
      const key = propertyNameText(n.name)
      const value = n.initializer && skipOuter(n.initializer)
      const fn = !value ? undefined
        : isAnonymousFunction(value) ? value
        : ts.isCallExpression(value) && wrapperBindingValue(n) ? matchWrapperCall(value, checker)?.fn
        : undefined
      if (key && fn) add(sf, { own: key, short: key, kind: "method", range: n, keys: [n, fn], fn, isStatic: isStaticMember(n) })
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text && n.initializer) {
      const statement = ts.isVariableStatement(n.parent.parent) ? n.parent.parent : undefined
      const range = statement && statement.declarationList.declarations.length === 1 ? statement : n
      bindValue(sf, n.name.text, n.name.text, range, [n], skipOuter(n.initializer), wrapperBindingValue(n) !== undefined)
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = assignmentTarget(n.left)
      if (!target) return
      const range = ts.isExpressionStatement(n.parent) ? n.parent : n
      bindValue(sf, target.name, target.short, range, [n, n.left], skipOuter(n.right), wrapperBindingValue(n) !== undefined, target.member)
    } else if (ts.isExportAssignment(n)) {
      const own = n.isExportEquals ? "module.exports" : "default"
      bindValue(sf, own, own, n, [n], skipOuter(n.expression), wrapperBindingValue(n) !== undefined)
    }
  }

  // Declarations reachable through the exports of the file's module (ES modules and CommonJS).
  const exportedDeclarations = (sf: ts.SourceFile): Set<ts.Node> => {
    const out = new Set<ts.Node>()
    const moduleSymbol = moduleSymbolOf(sf, checker)
    if (!moduleSymbol) return out
    const seen = new Set<ts.Symbol>()
    const markValue = (value: ts.Expression): void => {
      const e = skipOuter(value)
      if (ts.isIdentifier(e)) markSymbol(checker.getSymbolAtLocation(e))
      else if (ts.isObjectLiteralExpression(e)) {
        for (const p of e.properties) {
          out.add(p)
          if (ts.isShorthandPropertyAssignment(p)) markSymbol(checker.getShorthandAssignmentValueSymbol(p))
          else if (ts.isPropertyAssignment(p)) markValue(p.initializer)
        }
      }
    }
    const markSymbol = (symbol: ts.Symbol | undefined): void => {
      if (!symbol || seen.has(symbol) || isTypeOnlyAlias(symbol, checker)) return
      seen.add(symbol)
      if (symbol.flags & ts.SymbolFlags.Alias) markSymbol(checker.getAliasedSymbol(symbol))
      for (const d of symbol.declarations ?? []) {
        if (d.getSourceFile() !== sf) continue
        out.add(d)
        if (ts.isShorthandPropertyAssignment(d)) markSymbol(checker.getShorthandAssignmentValueSymbol(d))
        else if (ts.isPropertyAssignment(d)) markValue(d.initializer)
        else if (ts.isExportAssignment(d)) markValue(d.expression)
        else if (ts.isBinaryExpression(d)) markValue(d.right)
        else if (ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d) {
          out.add(d.parent)
          markValue(d.parent.right)
        }
      }
    }
    for (const s of checker.getExportsOfModule(moduleSymbol)) markSymbol(s)
    markSymbol(moduleSymbol.exports?.get(ts.InternalSymbolName.ExportEquals))
    return out
  }

  /** sha1 of the node's own text: without the outermost nested nodes, for a module also without its link statements. */
  const hashOf = (e: Entry): string => {
    const text = e.sf.text
    const cuts: Range[] = e.node.kind === "module" ? [...linksOf.get(e.node.file)!] : []
    let last = -1
    for (const o of entriesOf.get(e.node.file)!) {
      if (o === e || o.node.kind === "module" || o.start < e.start || o.end > e.end || o.start < last) continue
      cuts.push(cutRange(text, o.pos, o.start, o.end, e.start))
      last = o.end
    }
    return hashOwnText(ownText(text, e.start, e.end, cuts, literalsOf.get(e.node.file)!))
  }

  const inFileOrder = (a: Entry, b: Entry) =>
    a.node.kind === "module" ? -1 : b.node.kind === "module" ? 1 : a.start - b.start || b.end - a.end

  ordered.forEach((file, rank) => {
    const sf = bundle.sourceFile(file.path)
    fileOf.set(sf, { path: file.path, rank })
    taken.set(file.path, new Set())
    entriesOf.set(file.path, [])
    const module: GraphNode = {
      id: `${file.path}#<module>`,
      kind: "module",
      name: uniqueName(file.path, "<module>"),
      file: file.path,
      startLine: 1,
      endLine: Math.max(1, file.lines),
      exported: false,
      signature: "<module>",
      hash: "",
      externalCalls: [],
      dynamicCalls: 0,
    }
    modules.set(file.path, module)
    owners.set(sf, module)
    const entry: Entry = { node: module, own: module.name, sf, rank, pos: 0, start: 0, end: sf.text.length, exportKeys: [] }
    entries.set(module, entry)
    entriesOf.get(file.path)!.push(entry)
    linksOf.set(file.path, sf.statements.filter(isLinkStatement).map((s) => cutRange(sf.text, s.pos, s.getStart(sf), s.end, 0)))
    const literals: Range[] = []
    literalsOf.set(file.path, literals)
    const visit = (n: ts.Node): void => {
      if (isLiteralText(n)) literals.push([n.getStart(sf), n.end])
      inspect(sf, n)
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
    literals.sort((a, b) => a[0] - b[0])   // ownText looks them up by position
  })

  for (const file of ordered) {
    const list = entriesOf.get(file.path)!.sort(inFileOrder)
    const exported = exportedDeclarations(list[0].sf)
    for (const e of list) {
      if (e.node.kind === "module") continue
      // a node nested in a function is never exported; members follow their class
      if (e.parent && e.parent.node.kind !== "class") continue
      e.node.exported = (e.parent?.node.exported ?? false) || e.exportKeys.some((k) => exported.has(k))
    }
    for (const e of list) {
      e.node.hash = hashOf(e)
      nodes.push(e.node)
    }
  }

  const claimed = new Map<ts.Node, GraphNode>()   // claimed function → its node
  const claimedNodes = new Set<GraphNode>()
  const openHashes = new Set<Entry>()   // entries whose hash a claim left open; see finishHashes
  const claimAnonymous = (fn: AnonymousFunction, name: string): GraphNode => {
    const existing = claimed.get(fn) ?? functions.get(fn)
    if (existing) return existing
    const sf = fn.getSourceFile()
    const file = fileOf.get(sf)
    if (!file) throw new Error(`Function is not in a project file: ${sf.fileName}`)
    const outer = enclosing(fn)
    const node = createEntry(sf, uniqueName(file.path, name), outer, {
      own: name, short: name, kind: "function", range: fn, keys: [fn], fn,
    })
    claimed.set(fn, node)
    claimedNodes.add(node)
    const entry = entries.get(node)!
    const list = entriesOf.get(file.path)!
    const after = (o: Entry) => o.rank > entry.rank || (o.rank === entry.rank && inFileOrder(o, entry) > 0)
    const inFile = list.findIndex(after)
    list.splice(inFile === -1 ? list.length : inFile, 0, entry)
    const inAll = nodes.findIndex((n) => after(entries.get(n)!))
    nodes.splice(inAll === -1 ? nodes.length : inAll, 0, node)
    // Named nodes inside fn are renamed as if fn had carried the name from the start (objects keep their identity).
    // A node claimed earlier keeps its name and id, and so does everything below it: a claimed node directly
    // inside fn is only re-parented to the new node.
    const inside = list.filter((o) => o !== entry && o.node.kind !== "module" && o.start >= entry.start && o.end <= entry.end)
    const frozen = new Set<Entry>()
    const renamed: Entry[] = []
    for (const o of inside) { // in file order: a parent comes before its children
      const parentInside = o.parent !== undefined && inside.includes(o.parent)
      if (claimedNodes.has(o.node) || (parentInside && frozen.has(o.parent!))) {
        frozen.add(o)
        if (!parentInside) {
          o.parent = entry
          o.node.parent = node.id
        }
      } else renamed.push(o)
    }
    const used = taken.get(file.path)!
    for (const o of renamed) used.delete(o.node.name)
    for (const o of renamed) {
      const parent = o.parent && inside.includes(o.parent) ? o.parent : entry
      o.parent = parent
      o.node.name = uniqueName(file.path, `${parent.node.name}.${o.own}`)
      o.node.id = `${file.path}#${o.node.name}`
      o.node.parent = parent.node.id
    }
    for (const e of [entry, entries.get(outer)!]) {
      e.node.hash = ""
      openHashes.add(e)
    }
    return node
  }

  const finishHashes = (): void => {
    for (const e of openHashes) e.node.hash = hashOf(e)
    openHashes.clear()
  }

  return {
    nodes,
    signatureOf: (node) => entries.get(node)?.fn,
    byDeclaration: (decl) => declarations.get(decl),
    enclosing,
    moduleOf,
    claimAnonymous,
    callbacks,
    claimCallbacks() {
      for (const fn of pendingCallbacks) {
        if (functions.has(fn)) continue
        claimAnonymous(fn, fn.name!.text)
        callbacks.add(fn)
      }
      pendingCallbacks.clear()
    },
    finishHashes,
  }
}
