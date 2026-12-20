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

/** Base type symbol → project classes and interfaces that name it in `extends` or `implements`. */
type HeritageIndex = Map<ts.Symbol, HeritageDeclaration[]>

const heritageIndexes = new WeakMap<ProgramBundle, HeritageIndex>()

/** The symbol other code names a class or interface by: its own name, or the variable of `const X = class {}`. */
function typeSymbolOf(d: HeritageDeclaration, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (d.name) return checker.getSymbolAtLocation(d.name)
  let p: ts.Node = d.parent
  while (ts.isParenthesizedExpression(p)) p = p.parent
  return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? checker.getSymbolAtLocation(p.name) : undefined
}

/** Built once per bundle from the project files of the table. */
function heritageIndex(bundle: ProgramBundle, table: NodeTable): HeritageIndex {
  let index = heritageIndexes.get(bundle)
  if (index) return index
  const { checker } = bundle
  const children: HeritageIndex = new Map()
  const visit = (n: ts.Node): void => {
    if ((ts.isClassLike(n) || ts.isInterfaceDeclaration(n)) && n.heritageClauses) {
      for (const clause of n.heritageClauses) {
        for (const t of clause.types) {
          const e = skipOuter(t.expression)
          let base = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(e) ? e.name : e)
          if (base && base.flags & ts.SymbolFlags.Alias) base = checker.getAliasedSymbol(base)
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
  index = children
  heritageIndexes.set(bundle, index)
  return index
}

const isInstanceMember = (m: ts.Node): m is ts.MethodDeclaration | ts.PropertyDeclaration | ts.MethodSignature | ts.PropertySignature =>
  (ts.isMethodDeclaration(m) || ts.isPropertyDeclaration(m) || ts.isMethodSignature(m) || ts.isPropertySignature(m))
  && !isStaticMember(m)

/**
 * The nodes a call may dispatch to besides its declared target (unsure `dispatch` links). For each declaration
 * that is an instance member of a class or an interface (a method, a method or property signature, an abstract
 * method, a class field), the same-named instance member nodes of every project class that extends or implements
 * its owner, directly or through other classes and interfaces. Static members give nothing; calls through `super`
 * are the caller's to exclude. Ordered by id.
 */
export function dispatchTargets(declarations: ts.Declaration[], bundle: ProgramBundle, table: NodeTable): GraphNode[] {
  const out = new Set<GraphNode>()
  for (const d of declarations) {
    if (!isInstanceMember(d) || !(ts.isClassLike(d.parent) || ts.isInterfaceDeclaration(d.parent))) continue
    const name = propertyNameText(d.name)
    const owner = typeSymbolOf(d.parent, bundle.checker)
    if (name === undefined || !owner) continue
    const index = heritageIndex(bundle, table)
    const seen = new Set<ts.Symbol>([owner])
    const queue = [owner]
    while (queue.length > 0) {
      for (const child of index.get(queue.shift()!) ?? []) {
        if (ts.isClassLike(child)) {
          for (const m of child.members) {
            const node = isInstanceMember(m) && propertyNameText(m.name) === name ? table.byDeclaration(m) : undefined
            if (node) out.add(node)
          }
        }
        const symbol = typeSymbolOf(child, bundle.checker)
        if (symbol && !seen.has(symbol)) {
          seen.add(symbol)
          queue.push(symbol)
        }
      }
    }
  }
  return [...out].sort(byId)
}
