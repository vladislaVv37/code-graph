import ts from "typescript"
import { resolvedFileOf } from "./imports.js"
import { importBindingOfDeclaration, isRequireCall, memberChain, moduleSymbolOf, skipOuter } from "./nodes.js"
import type { ProgramBundle } from "./program.js"

/**
 * CommonJS where the compiler gives no target: `require` and `exports` are read in any file the way the
 * compiler reads them in a `.js` file. This module finds the file and the names an expression or a binding is tied
 * to (its module path) and looks those names up among the exports of the file. The resolver and the express detector
 * both use it; neither has its own copy of these rules. They call it only where the compiler gave no target.
 *
 * What the rule does not follow:
 * - an object made with `new` from a required class in the requiring file (`const pad = new Pad(); pad.save()`), and
 *   the value a call returned (`require("./db").make().get()`): their method calls stay with name matching;
 * - `Object.assign(module.exports, …)`; `exports.a = exports.b = fn` reaches `b` only, and
 *   `module.exports = exports = fn` reaches nothing: the compiler does no better in a `.js` file;
 * - `require` is told by its name, and so are `exports` and `module`: a name declared in a project file (a parameter,
 *   a variable) is an ordinary name;
 * - the `exported` flag of a node and the `exports` entry-point detector still read only what the compiler calls an
 *   export: a `.ts` file that exports through `exports.x = …` gives no `export` entry points.
 */

/** A project file and the names read from it: `require("./x").a.b` → the file of `./x`, ["a", "b"]. */
export interface ModulePath {
  file: ts.SourceFile
  names: string[]
}

/**
 * What a lookup found, with the number of steps spent to reach it: a symbol the compiler knows, or an assignment read
 * from the text, as the declaration the compiler gives for it in a `.js` file (the left side of `exports.N = V` and
 * `module.exports.N = V`, the whole `module.exports = V`).
 */
export type ModuleValue = ({ symbol: ts.Symbol } | { declaration: ts.Declaration }) & { steps: number }

export interface CommonJs {
  /** The module path of `require("./x").a`, of `m.a` with `m` bound by an import or `require`, of `exports.a`. */
  pathOf(expr: ts.Expression): ModulePath | undefined
  /** The module path of a name bound by an import or `require` (importBindingOfDeclaration). */
  pathOfBinding(d: ts.Declaration): ModulePath | undefined
  /** The module path of a declaration whose value is a `require` written in place: `exports.pad = require("./pad")`, `{ pad: require("./pad") }`. */
  pathOfRequired(d: ts.Declaration): ModulePath | undefined
  /** The values the names of the path stand for; `steps` is the count so far, no value is reached past `maxSteps`. */
  lookup(path: ModulePath, steps: number, maxSteps: number): ModuleValue[]
}

/** An assignment to `exports.N`, `module.exports.N` (name N) or `module.exports` (no name) read from the text. */
interface TextExport {
  name: string | undefined
  declaration: ts.Declaration
}

/** Built once per file; a source file belongs to one program, so its checker and project files are always the same. */
const textExportTables = new WeakMap<ts.SourceFile, TextExport[]>()
const compilerExportLists = new WeakMap<ts.SourceFile, ts.Symbol[]>()

/**
 * The exports the compiler knows of a file: those of an ES module or of a CommonJS `.js` file, then the value of
 * `module.exports = …` / `export = …` and, for `module.exports = { f, g }`, its properties.
 */
export function compilerExports(sf: ts.SourceFile, checker: ts.TypeChecker): ts.Symbol[] {
  let list = compilerExportLists.get(sf)
  if (!list) {
    list = []
    const moduleSymbol = moduleSymbolOf(sf, checker)
    if (moduleSymbol) {
      list.push(...checker.getExportsOfModule(moduleSymbol))
      const exportEquals = moduleSymbol.exports?.get(ts.InternalSymbolName.ExportEquals)
      if (exportEquals) list.push(exportEquals, ...checker.getPropertiesOfType(checker.getTypeOfSymbol(exportEquals)))
    }
    compilerExportLists.set(sf, list)
  }
  return list
}

/** The expression a declaration holds: `const a = V`, `{ a: V }`, `x.a = V`, `export default V`. */
export function valueOfDeclaration(d: ts.Declaration): ts.Expression | undefined {
  if (ts.isVariableDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertyDeclaration(d)) return d.initializer
  if (ts.isExportAssignment(d)) return d.expression
  const assignment = ts.isBinaryExpression(d) ? d
    : d.parent && ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d ? d.parent : undefined
  return assignment?.operatorToken.kind === ts.SyntaxKind.EqualsToken ? assignment.right : undefined
}

export function createCommonJs(bundle: ProgramBundle, projectFiles: ReadonlySet<ts.SourceFile>): CommonJs {
  const { checker, program } = bundle

  /** `exports` and `module` are free: declared nowhere in the project but as the module of the file itself. */
  const isFree = (id: ts.Identifier): boolean => {
    const sf = id.getSourceFile()
    return (checker.getSymbolAtLocation(id)?.declarations ?? []).every((d) => d === sf || !projectFiles.has(d.getSourceFile()))
  }

  /** The project file a module path written as a literal resolves to; undefined for packages, missing files, `.json`, `.d.ts`. */
  const fileOf = (literal: ts.Expression | undefined): ts.SourceFile | undefined => {
    if (!literal || !ts.isStringLiteralLike(literal)) return undefined
    const resolved = resolvedFileOf(literal, bundle)
    const sf = resolved === undefined ? undefined : program.getSourceFile(resolved)
    return sf && projectFiles.has(sf) ? sf : undefined
  }

  /** `exports.N` → N, `module.exports.N` → N, `module.exports` → ""; undefined for anything else. */
  const exportsName = (e: ts.Expression): string | undefined => {
    const chain = memberChain(e)
    if (!chain || !ts.isIdentifier(chain.root)) return undefined
    const { root, members } = chain
    if (root.text === "exports" && members.length === 1 && isFree(root)) return members[0]
    if (root.text === "module" && members[0] === "exports" && members.length <= 2 && isFree(root)) return members[1] ?? ""
    return undefined
  }

  /** Every `exports.N = V`, `module.exports.N = V` and `module.exports = V` of the file, wherever it stands. */
  const textExports = (sf: ts.SourceFile): TextExport[] => {
    let table = textExportTables.get(sf)
    if (!table) {
      const found: TextExport[] = []
      const visit = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const name = exportsName(n.left)
          if (name === "") found.push({ name: undefined, declaration: n })
          else if (name !== undefined) {
            const left = n.left
            const declaration = ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left) ? left : n
            found.push({ name, declaration })
          }
        }
        ts.forEachChild(n, visit)
      }
      ts.forEachChild(sf, visit)
      textExportTables.set(sf, (table = found))
    }
    return table
  }

  const pathOfBinding = (d: ts.Declaration): ModulePath | undefined => {
    const binding = importBindingOfDeclaration(d)
    const file = fileOf(binding?.specifier)
    return file && { file, names: binding!.path }
  }

  const pathOf = (expr: ts.Expression): ModulePath | undefined => {
    const chain = memberChain(expr)
    if (!chain) return undefined
    const { root, members } = chain
    if (isRequireCall(root)) {
      const file = fileOf(root.arguments[0])
      return file && { file, names: members }
    }
    if (root.text === "exports" && isFree(root)) return members.length > 0 ? { file: root.getSourceFile(), names: members } : undefined
    if (root.text === "module" && members[0] === "exports" && isFree(root)) {
      return members.length > 1 ? { file: root.getSourceFile(), names: members.slice(1) } : undefined
    }
    for (const d of checker.getSymbolAtLocation(root)?.declarations ?? []) {
      const bound = pathOfBinding(d)
      if (bound) return { file: bound.file, names: [...bound.names, ...members] }
    }
    return undefined
  }

  const pathOfRequired = (d: ts.Declaration): ModulePath | undefined => {
    const value = valueOfDeclaration(d)
    return value && isRequireCall(skipOuter(value)) ? pathOf(value) : undefined
  }

  type Value = { symbol: ts.Symbol } | { declaration: ts.Declaration }

  /** The values of the whole module: what the compiler has for it, else every `module.exports = V` of the text. */
  const moduleValues = (sf: ts.SourceFile): Value[] => {
    const exportEquals = moduleSymbolOf(sf, checker)?.exports?.get(ts.InternalSymbolName.ExportEquals)
    if (exportEquals) return [{ symbol: exportEquals }]
    return textExports(sf).filter((t) => t.name === undefined).map((t) => ({ declaration: t.declaration }))
  }

  /** The module paths a value has of its own: `exports.pad = require("./pad")`, `{ pad: require("./pad") }`, `module.exports = impl`. */
  const pathsOfValue = (v: Value): ModulePath[] => {
    const out: ModulePath[] = []
    const fromDeclaration = (d: ts.Declaration, shorthandAllowed: boolean): void => {
      if (!projectFiles.has(d.getSourceFile())) return
      if (shorthandAllowed && ts.isShorthandPropertyAssignment(d)) {
        for (const inner of checker.getShorthandAssignmentValueSymbol(d)?.declarations ?? []) fromDeclaration(inner, false)
        return
      }
      const value = valueOfDeclaration(d)
      const path = pathOfBinding(d) ?? (value && pathOf(value))
      if (path) out.push(path)
    }
    if ("symbol" in v) for (const d of v.symbol.declarations ?? []) fromDeclaration(d, true)
    else fromDeclaration(v.declaration, false)
    return out
  }

  const typeOfValue = (v: Value): ts.Type | undefined => {
    if ("symbol" in v) return checker.getTypeOfSymbol(v.symbol)
    const value = valueOfDeclaration(v.declaration)
    return value && checker.getTypeAtLocation(value)
  }

  const lookup = (path: ModulePath, steps: number, maxSteps: number): ModuleValue[] => {
    const out: ModuleValue[] = []
    const entered = new Set<string>()   // file and names: a loop of files handing each other on ends without a target

    const inFile = (sf: ts.SourceFile, names: string[], at: number): void => {
      const key = `${sf.fileName}\n${names.join("\n")}`
      if (at > maxSteps || entered.has(key)) return
      entered.add(key)
      if (names.length === 0) {
        for (const v of moduleValues(sf)) onValue(v, [], at)
        return
      }
      const [first, ...rest] = names
      // 1. the exports the compiler knows, 2. assignments read from the text, 3. a property of the module's value
      const known: Value[] = compilerExports(sf, checker).filter((s) => s.name === first).map((symbol) => ({ symbol }))
      const found = known.length > 0 ? known
        : textExports(sf).filter((t) => t.name === first).map((t): Value => ({ declaration: t.declaration }))
      if (found.length > 0) for (const v of found) onValue(v, rest, at + 1)
      else for (const v of moduleValues(sf)) onValue(v, names, at + 1)
    }

    /** A value with names still to read: a module path of its own hands them on, else the property of its type. */
    const onValue = (v: Value, names: string[], at: number): void => {
      if (at > maxSteps) return
      const paths = pathsOfValue(v)
      if (paths.length > 0) {
        for (const p of paths) inFile(p.file, [...p.names, ...names], at + 1)
        return
      }
      if (names.length === 0) {
        out.push({ ...v, steps: at })
        return
      }
      const type = typeOfValue(v)
      const property = type && checker.getPropertyOfType(type, names[0])
      if (property) onValue({ symbol: property }, names.slice(1), at + 1)
    }

    inFile(path.file, path.names, steps + 1)
    return out
  }

  return { pathOf, pathOfBinding, pathOfRequired, lookup }
}
