import ts from "typescript"
import type { GraphNode } from "../model.js"
import { createCommonJs, type ModulePath, type ModuleValue } from "./commonjs.js"
import { isAliasLikeSpecifier, isMissingImport } from "./imports.js"
import {
  awaitedImportBinding, importBindingOf, isRequireCall, matchWrapperCall, moduleSymbolOf, skipOuter, wrapperBindingValue,
  type NodeTable,
} from "./nodes.js"
import type { ProgramBundle } from "./program.js"

export interface Resolution {
  targets: GraphNode[]              // usually 0 or 1 node; several for a transparent wrapper binding
  declarations: ts.Declaration[]    // declarations the compiler led to
  declaredInProject: boolean        // at least one declaration lies in a project file
}
export interface Resolver {
  resolve(expr: ts.Node): Resolution
  resolveSymbol(symbol: ts.Symbol): Resolution   // the same walk from a symbol (for example one of `getExportsOfModule`)
}

/** How many links (alias, `const a = b`, shorthand, wrapper argument) a resolution follows at most. */
const MAX_STEPS = 8

const isLiteralKey = (e: ts.Expression): e is ts.StringLiteralLike | ts.NumericLiteral =>
  ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)

/**
 * The reference a declaration hands its value on from: an identifier, a property access or an element access with a
 * literal key on the right of `const a = b.c`, `{ a: b }`, a class field, `exports.a = b.c`, `export default b`.
 */
export function forwardedReference(d: ts.Declaration): ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined {
  let value: ts.Expression | undefined
  if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) value = d.initializer
  else if (ts.isExportAssignment(d)) value = d.expression
  else {
    const assignment = ts.isBinaryExpression(d) ? d
      : d.parent && ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d ? d.parent : undefined
    if (assignment?.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = assignment.right
  }
  const e = value && skipOuter(value)
  if (!e) return undefined
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) return e
  return ts.isElementAccessExpression(e) && isLiteralKey(skipOuter(e.argumentExpression)) ? e : undefined
}

/**
 * A module path that names a package: not relative or absolute, and either resolved to a module outside the project
 * (an alias-like path that leads into `node_modules` included) or not resolved and not alias-like (`@/…`, `~/…`,
 * `#…`, a match of `paths`). `@scope/pkg` is a package, found or not.
 */
export function isPackageSpecifier(specifier: ts.StringLiteralLike, bundle: ProgramBundle, projectFiles: ReadonlySet<ts.SourceFile>): boolean {
  const text = specifier.text
  if (text === "" || text.startsWith(".") || text.startsWith("/") || /^[A-Za-z]:[\\/]/.test(text)) return false
  const module = bundle.checker.getSymbolAtLocation(specifier)?.valueDeclaration
  if (module) return !(ts.isSourceFile(module) && projectFiles.has(module))
  return !isAliasLikeSpecifier(text, bundle.program.getCompilerOptions())
}

/** A declaration of a function parameter, including names destructured from it. */
function isParameterLike(d: ts.Node): boolean {
  while (ts.isBindingElement(d) || ts.isObjectBindingPattern(d) || ts.isArrayBindingPattern(d)) d = d.parent
  return ts.isParameter(d)
}

const hasDeclareModifier = (n: ts.Node): boolean =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)

/** Declarations that only describe a value someone else supplies: a call through them is never an unlinked reference. */
function isDescriptionOnly(d: ts.Declaration): boolean {
  if (isParameterLike(d) || ts.isTypeElement(d)) return true   // parameters; interface and type literal members
  if (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Abstract) return true
  if ((ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || ts.isConstructorDeclaration(d)) && !d.body) return true
  if (ts.isPropertyDeclaration(d) && !d.initializer) return true
  return ts.findAncestor(d, hasDeclareModifier) !== undefined   // ambient: `declare …`, also inside `declare module`
}

/**
 * The value a declaration holds: a variable, a name destructured in a variable declaration, a property assignment,
 * a class property with an initializer, an `x.y = value` assignment. `{ value: undefined }` is a holder without a
 * value expression (`let x`, `for (const f of list)`); undefined means the declaration holds no value of its own.
 */
function heldValue(d: ts.Declaration): { value: ts.Expression | undefined } | undefined {
  if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) return { value: d.initializer }
  if (ts.isShorthandPropertyAssignment(d)) return { value: undefined }   // reached only when the value has no declaration
  if (ts.isBindingElement(d)) {
    let root: ts.Node = d
    while (ts.isBindingElement(root) || ts.isObjectBindingPattern(root) || ts.isArrayBindingPattern(root)) root = root.parent
    return ts.isVariableDeclaration(root) ? { value: root.initializer } : undefined
  }
  const assignment = ts.isBinaryExpression(d) ? d
    : d.parent && ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d ? d.parent : undefined
  return assignment?.operatorToken.kind === ts.SyntaxKind.EqualsToken ? { value: assignment.right } : undefined
}

/**
 * Decides whether a call, `new` or JSX site whose target gave no node counts in `stats.unlinkedReferences`
 * (a reference to something that is not a node: the project uses a technique the rules do not know).
 * `declarations` are `Resolution.declarations`. True when one of them lies in a project file, is not a mere
 * description (parameter, interface member, abstract, bodiless or ambient declaration, property without initializer)
 * and either is a method declaration (it has a body, so its code is project code: a method of `new class { … }` or of
 * an object returned on the spot) or holds a value that comes from project code or from an unknown place. Accessors,
 * constructors and class expressions are not methods here. A value whose root (calls, `new`, property
 * accesses, `await` and tagged templates stripped) is a package import, an import that was not found, a name declared
 * only outside the project (standard library, installed types), a parameter, `this` or `super` is external and does
 * not count.
 */
export function isUnlinkedTarget(declarations: readonly ts.Declaration[], bundle: ProgramBundle,
  projectFiles: ReadonlySet<ts.SourceFile>): boolean {
  const { checker } = bundle

  const comesFromProject = (value: ts.Expression | undefined, steps: number): boolean => {
    if (!value) return true
    let e = skipOuter(value)
    for (;;) {
      if (isRequireCall(e) || (ts.isCallExpression(e) && e.expression.kind === ts.SyntaxKind.ImportKeyword)) {
        const arg = e.arguments[0]
        return !(arg && ts.isStringLiteralLike(arg) && (isPackageSpecifier(arg, bundle, projectFiles) || isMissingImport(arg, bundle)))
      }
      if (ts.isCallExpression(e) || ts.isNewExpression(e) || ts.isPropertyAccessExpression(e)
        || ts.isElementAccessExpression(e) || ts.isAwaitExpression(e)) e = skipOuter(e.expression)
      else if (ts.isTaggedTemplateExpression(e)) e = skipOuter(e.tag)
      else break
    }
    if (e.kind === ts.SyntaxKind.ThisKeyword || e.kind === ts.SyntaxKind.SuperKeyword) return false
    if (!ts.isIdentifier(e)) return true   // a literal, a function, an object: project code
    const binding = importBindingOf(e, checker)
    if (binding?.specifier && (isPackageSpecifier(binding.specifier, bundle, projectFiles)
      || isMissingImport(binding.specifier, bundle))) return false
    let symbol = checker.getSymbolAtLocation(e)
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    const decls = symbol?.declarations ?? []
    if (decls.length > 0 && decls.every((d) => !projectFiles.has(d.getSourceFile()))) return false
    if (decls.some(isParameterLike)) return false
    if (steps < MAX_STEPS) {
      for (const d of decls) {
        if (!projectFiles.has(d.getSourceFile()) || !(ts.isVariableDeclaration(d) || ts.isBindingElement(d))) continue
        const held = heldValue(d)
        if (held) return comesFromProject(held.value, steps + 1)
      }
    }
    return true   // a project node, an identifier without a declaration
  }

  return declarations.some((d) => {
    if (!projectFiles.has(d.getSourceFile()) || isDescriptionOnly(d)) return false
    if (ts.isMethodDeclaration(d)) return true
    const held = heldValue(d)
    return held !== undefined && comesFromProject(held.value, 0)
  })
}

/**
 * Resolves a callee or a referenced value to graph nodes. Accepts an identifier, a property
 * or element access (the property name is resolved), a shorthand property (its value), a JSX element (its tag)
 * or any other expression the checker gives a symbol for. Where the compiler gives no target, `require` and `exports`
 * are followed by the CommonJS rule (commonjs.ts): an expression without a symbol, a declaration that hands its value on
 * from such an expression, a name bound by an import or `require` whose walk reached no node, a declaration whose
 * value is a `require` written in place. Results are cached per symbol (and per module path) and shared: do not
 * mutate them.
 */
export function createResolver(bundle: ProgramBundle, table: NodeTable): Resolver {
  const { checker } = bundle
  const projectFiles = new Set(table.nodes.filter((n) => n.kind === "module").map((n) => bundle.sourceFile(n.file)))
  const bySymbol = new Map<ts.Symbol, Resolution>()
  const byPath = new Map<string, Resolution>()
  const commonJs = createCommonJs(bundle, projectFiles)

  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    if (ts.isShorthandPropertyAssignment(node)) return checker.getShorthandAssignmentValueSymbol(node)
    let e = ts.isJsxOpeningLikeElement(node) ? node.tagName : node
    e = skipOuter(e as ts.Expression)
    if (ts.isPropertyAccessExpression(e)) return checker.getSymbolAtLocation(e.name)
    if (ts.isElementAccessExpression(e)) {
      const key = skipOuter(e.argumentExpression)
      return isLiteralKey(key) ? checker.getSymbolAtLocation(key) : undefined
    }
    return checker.getSymbolAtLocation(e)
  }

  type Seen = Set<ts.Symbol | ts.Declaration>

  /** Walks from a symbol to nodes; the declarations where the walk ends (node or not) are collected in `leaves`. */
  const follow = (symbol: ts.Symbol, steps: number, targets: Set<GraphNode>, leaves: ts.Declaration[], seen: Seen): void => {
    if (seen.has(symbol)) return
    seen.add(symbol)
    if (symbol.flags & ts.SymbolFlags.Alias) {
      // a `.js` export assigned more than once (`exports.pick = a`, later `exports.pick = b`): the compiler's alias
      // leads only to the last value, while each assignment is a declaration of its own
      const declarations = symbol.declarations ?? []
      if (declarations.length > 1) {
        for (const d of declarations) followDeclaration(d, steps, targets, leaves, seen)
        return
      }
      // the whole module of a `.js` file that assigns `module.exports` more than once: the compiler resolves the
      // binding to the last value only, the CommonJS rule reads every assignment (when one of them hands on another
      // module, `module.exports = require("./other")`, it follows that module alone: the other values get no link)
      const whole = declarations.length === 1 ? commonJs.pathOfBinding(declarations[0]) : undefined
      const exportEquals = whole?.names.length === 0
        ? moduleSymbolOf(whole.file, checker)?.exports?.get(ts.InternalSymbolName.ExportEquals) : undefined
      if ((exportEquals?.declarations?.length ?? 0) > 1 && followBinding(declarations[0], steps, targets, leaves, seen)) return
      // an import whose module is not found resolves to the unknown symbol: no declaration, no target
      const aliased = checker.getAliasedSymbol(symbol)
      const before = targets.size
      const reached: ts.Declaration[] = []
      if (aliased !== symbol && aliased.declarations?.length) follow(aliased, steps + 1, targets, reached, seen)
      // the CommonJS rule: an alias that leads nowhere, or to a module and not to a value; what the compiler
      // reached stays the leaf unless the rule finds a node or the compiler reached nothing
      if (targets.size === before && steps < MAX_STEPS) {
        const byRule: ts.Declaration[] = []
        const found = (symbol.declarations ?? []).some((d) => followBinding(d, steps, targets, byRule, seen))
        if (targets.size > before || (found && reached.length === 0)) {
          leaves.push(...byRule)
          return
        }
      }
      leaves.push(...reached)
      return
    }
    for (const d of symbol.declarations ?? []) followDeclaration(d, steps, targets, leaves, seen)
  }

  /**
   * The values a CommonJS lookup found, walked on like declarations the compiler gave. False when the walk added
   * neither a target nor a leaf (the lookup found nothing new): the caller then goes on as without the rule.
   */
  const followValues = (values: ModuleValue[], targets: Set<GraphNode>, leaves: ts.Declaration[], seen: Seen): boolean => {
    const before = { targets: targets.size, leaves: leaves.length }
    for (const v of values) {
      if ("symbol" in v) follow(v.symbol, v.steps, targets, leaves, seen)
      else if (!seen.has(v.declaration)) {
        seen.add(v.declaration)
        followDeclaration(v.declaration, v.steps, targets, leaves, seen)
      }
    }
    return targets.size > before.targets || leaves.length > before.leaves
  }

  /** A name bound by an import or `require` (importBindingOfDeclaration), looked up in its file by the CommonJS rule. */
  const followBinding = (d: ts.Declaration, steps: number, targets: Set<GraphNode>, leaves: ts.Declaration[], seen: Seen): boolean => {
    const path = commonJs.pathOfBinding(d)
    return path !== undefined && followValues(commonJs.lookup(path, steps, MAX_STEPS), targets, leaves, seen)
  }

  const followDeclaration = (d: ts.Declaration, steps: number, targets: Set<GraphNode>, leaves: ts.Declaration[], seen: Seen): void => {
    const node = table.byDeclaration(d)
    if (node) {
      targets.add(node)
      leaves.push(d)
      return
    }
    if (steps < MAX_STEPS) {
      // The local binding has its own symbol. Look up the original name on the awaited
      // namespace, as for `lib.run()`. This also respects aliases and erased re-exports.
      const imported = awaitedImportBinding(d)
      if (imported) {
        const member = checker.getPropertyOfType(checker.getTypeAtLocation(imported.source), imported.name)
        if (member) {
          follow(member, steps + 1, targets, leaves, seen)
          return
        }
      }
      const shorthand = ts.isShorthandPropertyAssignment(d)
      const forwarded = shorthand ? undefined : forwardedReference(d)
      const next = shorthand ? checker.getShorthandAssignmentValueSymbol(d) : forwarded && symbolOf(forwarded)
      if (next && (!forwarded || ts.isIdentifier(forwarded))) {
        follow(next, steps + 1, targets, leaves, seen)
        return
      }
      // `const a = b.c`: an access that leads to no node leaves this declaration as the leaf
      const path = !next && forwarded ? commonJs.pathOf(forwarded) : undefined
      if (next || path) {
        const before = targets.size
        const reached: ts.Declaration[] = []
        if (next) follow(next, steps + 1, targets, reached, seen)
        else followValues(commonJs.lookup(path!, steps, MAX_STEPS), targets, reached, seen)
        if (targets.size > before) {
          leaves.push(...reached)
          return
        }
      }
      // transparent binding: a wrapper binding without a function of its own stands for the functions it wraps
      const value = projectFiles.has(d.getSourceFile()) ? wrapperBindingValue(d) : undefined
      const wrapper = value && matchWrapperCall(value, checker)
      if (wrapper && !wrapper.fn) {
        const before = targets.size
        for (const ref of wrapper.refs) {
          const s = symbolOf(ref)
          if (s) follow(s, steps + 1, targets, leaves, seen)
        }
        if (targets.size > before) return
      }
      // the CommonJS rule: a variable or destructured name bound by `require` that reached no node, and a declaration
      // whose value is a `require` written in place (`exports.pick = require("./other")` in a `.js` file, a property
      // `{ pick: require("./other") }` in any file): the compiler gives the name a symbol, and what its declaration
      // holds is the other module as a whole
      const required = commonJs.pathOfBinding(d) ?? commonJs.pathOfRequired(d)
      if (required && followValues(commonJs.lookup(required, steps, MAX_STEPS), targets, leaves, seen)) return
    }
    leaves.push(d)
  }

  const resolutionOf = (walk: (targets: Set<GraphNode>, leaves: ts.Declaration[]) => void): Resolution => {
    const targets = new Set<GraphNode>()
    const declarations: ts.Declaration[] = []
    walk(targets, declarations)
    return {
      targets: [...targets],
      declarations,
      declaredInProject: declarations.some((d) => projectFiles.has(d.getSourceFile())),
    }
  }

  const resolveSymbol = (symbol: ts.Symbol): Resolution => {
    let resolution = bySymbol.get(symbol)
    if (!resolution) {
      resolution = resolutionOf((targets, leaves) => follow(symbol, 0, targets, leaves, new Set()))
      bySymbol.set(symbol, resolution)
    }
    return resolution
  }

  /** An expression without a symbol: its module path, looked up by the CommonJS rule. */
  const resolvePath = (path: ModulePath): Resolution => {
    const key = `${path.file.fileName}\n${path.names.join("\n")}`
    let resolution = byPath.get(key)
    if (!resolution) {
      resolution = resolutionOf((targets, leaves) => followValues(commonJs.lookup(path, 0, MAX_STEPS), targets, leaves, new Set()))
      byPath.set(key, resolution)
    }
    return resolution
  }

  return {
    resolve(expr) {
      const symbol = symbolOf(expr)
      if (symbol) return resolveSymbol(symbol)
      const e = ts.isShorthandPropertyAssignment(expr) ? undefined
        : skipOuter((ts.isJsxOpeningLikeElement(expr) ? expr.tagName : expr) as ts.Expression)
      const path = e && commonJs.pathOf(e)
      return path ? resolvePath(path) : { targets: [], declarations: [], declaredInProject: false }
    },
    resolveSymbol,
  }
}
