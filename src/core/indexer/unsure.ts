import ts from "typescript"
import { byCode } from "../graph/index.js"
import type { GraphNode } from "../model.js"
import { isStaticMember } from "./describe.js"
import { isExportList, isExportsTarget, propertyNameText, skipOuter, type NodeTable } from "./nodes.js"
import type { ProgramBundle } from "./program.js"

/** Most candidates a name-only method call may link to; with more, the call gives no link. */
export const MAX_NAME_MATCH_CANDIDATES = 5

/** The global types whose instance methods are built-in names. */
const BUILTIN_TYPES = ["Array", "String", "Map", "Set", "Promise", "Object", "Function", "RegExp", "Date", "Number"]

const byId = (a: GraphNode, b: GraphNode) => byCode(a.id, b.id)

const projectSourceFiles = (table: NodeTable, bundle: ProgramBundle): ts.SourceFile[] =>
  table.nodes.filter((n) => n.kind === "module").map((n) => bundle.sourceFile(n.file))

/** The member name of `x.name` or `x["name"]`; undefined for other expressions and computed keys. */
export function accessedName(e: ts.Expression): string | undefined {
  e = skipOuter(e)
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  if (ts.isElementAccessExpression(e)) {
    const key = skipOuter(e.argumentExpression)
    if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text
  }
  return undefined
}

/**
 * Member name → the project nodes a name-only call `x.name()` may reach (unsure `name-match` links):
 * methods of classes (a class field holding a function included), methods and function properties of named object
 * literals, functions assigned to a property. Not candidates: members of an export-list literal, functions assigned
 * to `exports.x` or `module.exports.x`, accessors, constructors. Nodes of each name are ordered by id.
 */
export function memberCandidates(table: NodeTable, bundle: ProgramBundle): Map<string, GraphNode[]> {
  const byName = new Map<string, Set<GraphNode>>()
  const add = (name: string | undefined, decl: ts.Node): void => {
    const node = name === undefined ? undefined : table.byDeclaration(decl)
    if (!node || name === undefined) return
    let set = byName.get(name)
    if (!set) byName.set(name, (set = new Set()))
    set.add(node)
  }
  const visit = (n: ts.Node): void => {
    if ((ts.isMethodDeclaration(n) || ts.isPropertyDeclaration(n)) && ts.isClassLike(n.parent)) add(propertyNameText(n.name), n)
    else if ((ts.isMethodDeclaration(n) || ts.isPropertyAssignment(n)) && ts.isObjectLiteralExpression(n.parent)) {
      if (!isExportList(n.parent)) add(propertyNameText(n.name), n)
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && !isExportsTarget(n.left)) {
      add(accessedName(n.left), n)
    }
    ts.forEachChild(n, visit)
  }
  for (const sf of projectSourceFiles(table, bundle)) ts.forEachChild(sf, visit)
  return new Map([...byName].map(([name, set]) => [name, [...set].sort(byId)]))
}

const builtinNames = new WeakMap<ts.Program, Set<string>>()

/**
 * True when `name` is a callable instance member of one of the ten global types of the loaded standard library
 * (`push`, `find`, `get`, `then`, `toString`). Static members (`Object.keys`, `Promise.all`) do not count.
 */
export function isBuiltinMethodName(name: string, bundle: ProgramBundle): boolean {
  let names = builtinNames.get(bundle.program)
  if (!names) {
    const { checker } = bundle
    names = new Set()
    for (const typeName of BUILTIN_TYPES) {
      const symbol = checker.resolveName(typeName, undefined, ts.SymbolFlags.Interface, false)
      if (!symbol) continue
      for (const member of checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(symbol))) {
        if (checker.getTypeOfSymbol(member).getCallSignatures().length > 0) names.add(member.name)
      }
    }
    builtinNames.set(bundle.program, names)
  }
  return names.has(name)
}

type HeritageDeclaration = ts.ClassLikeDeclaration | ts.InterfaceDeclaration

interface DispatchIndex {
  children: Map<ts.Symbol, HeritageDeclaration[]>     // base type → classes and interfaces naming it in extends or implements
  literals: Map<ts.Symbol, Map<string, GraphNode[]>>  // contextual type → member name → object methods
  implementations: Map<ts.Symbol, Map<string, GraphNode[]>> // receiver type → member name → all implementations
}

const dispatchIndexes = new WeakMap<ProgramBundle, DispatchIndex>()

/** Use the type itself for an object type alias, and the variable for `const X = class {}`. */
function typeSymbolOf(d: HeritageDeclaration | ts.TypeLiteralNode, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (ts.isTypeLiteralNode(d)) return checker.getTypeAtLocation(d).getSymbol()
  if (d.name) return checker.getSymbolAtLocation(d.name)
  let p: ts.Node = d.parent
  while (ts.isParenthesizedExpression(p)) p = p.parent
  return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? checker.getSymbolAtLocation(p.name) : undefined
}

/**
 * TypeScript supplies the expected type in `const a: I = { … }` and `{ … } satisfies I`. Index by that type's
 * symbol because two different interfaces may inherit the same method from a common base.
 */
function indexLiteral(literal: ts.ObjectLiteralExpression, checker: ts.TypeChecker, table: NodeTable,
  literals: DispatchIndex["literals"]): void {
  let members: Map<string, GraphNode[]> | undefined
  for (const member of literal.properties) {
    if (!ts.isMethodDeclaration(member) && !ts.isPropertyAssignment(member)) continue
    const node = table.byDeclaration(member)
    if (!node) continue
    const name = propertyNameText(member.name)
    if (name === undefined) continue
    if (!members) {
      const type = checker.getContextualType(literal)?.getNonNullableType()
      const owner = type?.getSymbol()
      if (!owner || !(owner.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeLiteral))) return
      members = literals.get(owner)
      if (!members) literals.set(owner, (members = new Map()))
    }
    const list = members.get(name)
    if (list) list.push(node)
    else members.set(name, [node])
  }
}

/** Built once per bundle from the project files of the table. */
function dispatchIndex(bundle: ProgramBundle, table: NodeTable): DispatchIndex {
  let index = dispatchIndexes.get(bundle)
  if (index) return index
  const { checker } = bundle
  const children: DispatchIndex["children"] = new Map()
  const literals: DispatchIndex["literals"] = new Map()
  const visit = (n: ts.Node): void => {
    if (ts.isObjectLiteralExpression(n)) indexLiteral(n, checker, table, literals)
    else if ((ts.isClassLike(n) || ts.isInterfaceDeclaration(n)) && n.heritageClauses) {
      for (const clause of n.heritageClauses) {
        for (const t of clause.types) {
          const e = skipOuter(t.expression)
          let base = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(e) ? e.name : e)
          if (base && base.flags & ts.SymbolFlags.Alias) base = checker.getAliasedSymbol(base)
          if (base && base.flags & ts.SymbolFlags.TypeAlias) base = checker.getDeclaredTypeOfSymbol(base).getSymbol()
          if (!base) continue
          const list = children.get(base)
          if (list) list.push(n)
          else children.set(base, [n])
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  for (const sf of projectSourceFiles(table, bundle)) ts.forEachChild(sf, visit)
  index = { children, literals, implementations: new Map() }
  dispatchIndexes.set(bundle, index)
  return index
}

const isInstanceMember = (m: ts.Node): m is ts.MethodDeclaration | ts.PropertyDeclaration | ts.MethodSignature | ts.PropertySignature =>
  (ts.isMethodDeclaration(m) || ts.isPropertyDeclaration(m) || ts.isMethodSignature(m) || ts.isPropertySignature(m))
  && !isStaticMember(m)

/** The receiver has already been narrowed. Sibling interfaces can inherit the same declaration. */
function implementationsFor(owner: ts.Symbol, name: string, index: DispatchIndex, checker: ts.TypeChecker, table: NodeTable) {
  const { children, literals, implementations } = index
  if (!children.has(owner)) return literals.get(owner)?.get(name) ?? []
  let methods = implementations.get(owner)
  if (!methods) implementations.set(owner, methods = new Map())
  const known = methods.get(name)
  if (known) return known

  // Many subclasses can share the same implementation. Cache each destination only once.
  const matches = new Set<GraphNode>()
  const seen = new Set<ts.Symbol>([owner])
  const queue = [owner]
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]
    for (const node of literals.get(current)?.get(name) ?? []) matches.add(node)
    for (const child of children.get(current) ?? []) {
      if (ts.isClassLike(child)) {
        // A class can implement an interface using an inherited method. The instance
        // type selects the nearest override, including for a class expression.
        const symbol = checker.getTypeAtLocation(child).getSymbol()
        const member = symbol && checker.getDeclaredTypeOfSymbol(symbol).getProperty(name)
        for (const m of member?.declarations ?? []) {
          const node = isInstanceMember(m) ? table.byDeclaration(m) : undefined
          if (node) matches.add(node)
        }
      }
      const symbol = typeSymbolOf(child, checker)
      if (symbol && !seen.has(symbol)) {
        seen.add(symbol)
        queue.push(symbol)
      }
    }
  }
  const result = [...matches]
  methods.set(name, result)
  return result
}

/**
 * Possible implementations of a member (unsure `dispatch` links), ordered by id. Follow object literals typed
 * by the interface or object type and classes that extend or implement it, including indirect descendants.
 * The caller excludes calls through `super`.
 */
export function dispatchTargets(declarations: ts.Declaration[], bundle: ProgramBundle, table: NodeTable,
  callee?: ts.Expression): GraphNode[] {
  const { checker } = bundle
  const out = new Set<GraphNode>()
  for (const d of declarations) {
    if (!isInstanceMember(d)) continue
    if (!ts.isClassLike(d.parent) && !ts.isInterfaceDeclaration(d.parent) && !ts.isTypeLiteralNode(d.parent)) continue
    const name = propertyNameText(d.name)
    let owner = typeSymbolOf(d.parent, checker)
    if (name === undefined || !owner) continue
    const index = dispatchIndex(bundle, table)
    // An inherited signature belongs to the base, but a call on a derived interface only reaches its own branch.
    if (!ts.isClassLike(d.parent) && callee && (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))) {
      const receiver = checker.getTypeAtLocation(callee.expression).getNonNullableType()
      const symbol = receiver.getSymbol()
      if (symbol && symbol !== owner && (symbol.flags & ts.SymbolFlags.Interface)
        && receiver.getProperty(name)?.declarations?.includes(d)) owner = symbol
    }
    for (const node of implementationsFor(owner, name, index, checker, table)) out.add(node)
  }
  return [...out].sort(byId)
}
