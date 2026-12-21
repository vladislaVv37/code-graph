import { isBuiltin } from "node:module"
import { dirname, resolve } from "node:path"
import ts from "typescript"
import { byCode } from "../graph/index.js"
import type { PackageImport } from "../model.js"
import type { ProjectView } from "../view/types.js"
import { isRequireCall, type NodeTable } from "./nodes.js"
import type { ProgramBundle } from "./program.js"
import { isPackageSpecifier } from "./resolve.js"
import type { ScannedFile } from "./scan.js"

export interface ImportLink { from: string; to: string; line: number; typeOnly?: true }     // project file paths
export interface ImportSites { declared: boolean; calls: ts.CallExpression[] }   // declared: an import or export declaration is among the sites
export interface UnresolvedImport { file: string; specifier: string; line: number }

/** Extensions of the files the scan reads as sources (scan.ts). */
const SOURCE_EXTENSIONS = new Set(["js", "cjs", "mjs", "jsx", "ts", "cts", "mts", "tsx"])

const isRelativeSpecifier = (text: string): boolean =>
  text === "." || text === ".." || text.startsWith("./") || text.startsWith("../")

/**
 * A key of `paths` matches the module path: `@/*` matches `@/lib/y`, a key without `*` matches itself.
 * A key that starts with `*` (the catch-all `"*"`) would match every package name and marks nothing.
 */
function matchesPathsKey(text: string, key: string): boolean {
  const star = key.indexOf("*")
  if (star === -1) return text === key
  if (star === 0) return false
  const prefix = key.slice(0, star)
  const suffix = key.slice(star + 1)
  return text.length >= prefix.length + suffix.length && text.startsWith(prefix) && text.endsWith(suffix)
}

/** A module path written as an alias of a project path: `@/…`, `~/…`, `#…`, or a match of `paths`. */
export function isAliasLikeSpecifier(text: string, options: ts.CompilerOptions): boolean {
  if (text.startsWith("@/") || text.startsWith("~/") || text.startsWith("#")) return true
  return Object.keys(options.paths ?? {}).some((key) => matchesPathsKey(text, key))
}

/**
 * Whether a module path that resolved to no file goes to `stats.unresolvedImports`: a relative path, unless a file
 * exists at exactly that path (`./styles.css`); an alias-like path, unless its last segment ends with an extension
 * that is not a source extension (`@/assets/icon.svg`). Package names never do.
 */
function isMissingProjectImport(text: string, fromAbs: string, options: ts.CompilerOptions, view: ProjectView): boolean {
  if (isRelativeSpecifier(text)) return !view.fileExists(resolve(dirname(fromAbs), text))
  if (!isAliasLikeSpecifier(text, options)) return false
  const last = text.slice(text.lastIndexOf("/") + 1)
  const dot = last.lastIndexOf(".")
  return dot === -1 || SOURCE_EXTENSIONS.has(last.slice(dot + 1))
}

const resolutionCaches = new WeakMap<ProgramBundle, ts.ModuleResolutionCache>()

/**
 * The file `ts.resolveModuleName` finds for a module path, with the options and the host of the program (so that a
 * declaration file the host hides is hidden here too); undefined when none.
 */
export function resolvedFileOf(literal: ts.StringLiteralLike, bundle: ProgramBundle): string | undefined {
  return resolvedModuleOf(literal, bundle)?.resolvedFileName
}

/** What `ts.resolveModuleName` finds for a module path (resolvedFileOf), with whether it was found through `node_modules`. */
function resolvedModuleOf(literal: ts.StringLiteralLike, bundle: ProgramBundle): ts.ResolvedModuleFull | undefined {
  const { program } = bundle
  const options = program.getCompilerOptions()
  let cache = resolutionCaches.get(bundle)
  if (!cache) {
    cache = ts.createModuleResolutionCache(program.getCurrentDirectory(),
      (s) => (ts.sys.useCaseSensitiveFileNames ? s : s.toLowerCase()), options)
    resolutionCaches.set(bundle, cache)
  }
  const sf = literal.getSourceFile()
  const mode = program.getModeForUsageLocation(sf, literal)
  return ts.resolveModuleName(literal.text, sf.fileName, options, bundle.host, cache, undefined, mode).resolvedModule
}

const missingImports = new WeakMap<ts.Node, boolean>()

/**
 * The module path of an import or `require` names a project file that was not found: exactly the imports that
 * `stats.unresolvedImports` lists. Calls through such an import give nothing.
 */
export function isMissingImport(literal: ts.StringLiteralLike, bundle: ProgramBundle): boolean {
  let missing = missingImports.get(literal)
  if (missing === undefined) {
    missing = resolvedFileOf(literal, bundle) === undefined
      && isMissingProjectImport(literal.text, literal.getSourceFile().fileName, bundle.program.getCompilerOptions(), bundle.view)
    missingImports.set(literal, missing)
  }
  return missing
}

/**
 * `import { type A, type B } from "x"`: every named import is marked `type` and there is no default name, so the
 * compiler drops the declaration unless verbatimModuleSyntax keeps it as `import "x"`.
 */
function importsOnlyTypes(n: ts.ImportDeclaration): boolean {
  const clause = n.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  const named = clause.namedBindings
  return clause.name === undefined && named !== undefined && ts.isNamedImports(named)
    && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly)
}

/** `export { type A } from "x"`: the same rule for a re-export. */
function exportsOnlyTypes(n: ts.ExportDeclaration): boolean {
  if (n.isTypeOnly) return true
  const clause = n.exportClause
  return clause !== undefined && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly)
}

/** "pg" for "pg/lib/x", "@prisma/client" for "@prisma/client/runtime", "node:fs" for "fs", "fs/promises" and "node:fs/promises". */
export function packageName(specifier: string): string {
  if (isBuiltin(specifier)) return `node:${specifier.replace(/^node:/, "").split("/")[0]}`
  const parts = specifier.split("/")
  return specifier.startsWith("@") && parts.length > 1 ? `${parts[0]}/${parts[1]}` : parts[0]
}

/**
 * Imports between project files, imports of packages and built-in modules, and the imports of project files that
 * were not found. An import is `import … from`, `import "x"`, `export … from`, `import x = require("x")`, and
 * `require("x")` and `import("x")` with a string literal anywhere in the file; `line` is the line of the statement
 * or call. Every path is resolved with `ts.resolveModuleName` and the options of the program.
 * `import type`, `export type … from`, `import type x = require("x")` and, unless verbatimModuleSyntax is on, a
 * declaration whose named imports or exports are all marked `type` give links with `typeOnly: true`.
 * A package is a module path that isPackageSpecifier accepts and that was either not resolved or resolved through
 * `node_modules`: an alias to a JSON or declaration file of the project names no package.
 * Links are one per (from, to, line, typeOnly), ordered by `from`, `line`, `to`; packages one per
 * (file, package, line, typeOnly), ordered by `file`, `line`, `package`; unresolved imports by `file`, `specifier`,
 * each pair once at its first occurrence.
 * `sites` holds every site of every link: whether a declaration is among them and every `require(…)` and
 * `import(…)` call, also one on the line of a declaration. Which node loads the target depends on where they stand.
 */
export function collectImports(bundle: ProgramBundle, files: ScannedFile[]): {
  links: ImportLink[]
  unresolved: UnresolvedImport[]
  sites: Map<ImportLink, ImportSites>
  packages: PackageImport[]
} {
  const { program } = bundle
  const pathOf = new Map(files.map((f) => [bundle.sourceFile(f.path), f.path]))
  const projectFiles = new Set(pathOf.keys())
  const verbatim = program.getCompilerOptions().verbatimModuleSyntax === true
  const links = new Map<string, ImportLink>()
  const sites = new Map<ImportLink, ImportSites>()
  const packages = new Map<string, PackageImport>()
  const unresolved = new Map<string, UnresolvedImport>()

  for (const file of files) {
    const sf = bundle.sourceFile(file.path)
    const onSpecifier = (literal: ts.Expression, at: ts.Node, typeOnly: boolean): void => {
      if (!ts.isStringLiteralLike(literal)) return
      const line = sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1
      const marks = typeOnly ? { typeOnly: true as const } : {}
      const resolved = resolvedModuleOf(literal, bundle)
      const target = resolved === undefined ? undefined : program.getSourceFile(resolved.resolvedFileName)
      const to = target && pathOf.get(target)
      if (to !== undefined) {
        const key = `${file.path}\n${to}\n${line}\n${typeOnly}`
        let link = links.get(key)
        if (!link) {
          links.set(key, (link = { from: file.path, to, line, ...marks }))
          sites.set(link, { declared: false, calls: [] })
        }
        const entry = sites.get(link)!
        if (ts.isCallExpression(at)) entry.calls.push(at)
        else entry.declared = true
      } else if (isMissingImport(literal, bundle)) {
        const key = `${file.path}\n${literal.text}`
        if (!unresolved.has(key)) unresolved.set(key, { file: file.path, specifier: literal.text, line })
      } else if ((resolved === undefined || resolved.isExternalLibraryImport === true) && isPackageSpecifier(literal, bundle, projectFiles)) {
        const name = packageName(literal.text)
        const key = `${file.path}\n${name}\n${line}\n${typeOnly}`
        if (!packages.has(key)) packages.set(key, { file: file.path, package: name, line, ...marks })
      }
      // anything else names a file of the project that is not a scanned source, also through an alias or `baseUrl`:
      // a JSON file, a declaration file, a style sheet, a source file the scan left out
    }
    const visit = (n: ts.Node): void => {
      // `declare module "x" { … }` only describes types
      if (ts.isModuleDeclaration(n) && (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Ambient)) return
      if (ts.isImportDeclaration(n)) {
        onSpecifier(n.moduleSpecifier, n, verbatim ? n.importClause?.isTypeOnly ?? false : importsOnlyTypes(n))
      } else if (ts.isExportDeclaration(n)) {
        if (n.moduleSpecifier) onSpecifier(n.moduleSpecifier, n, verbatim ? n.isTypeOnly : exportsOnlyTypes(n))
      } else if (ts.isImportEqualsDeclaration(n)) {
        if (ts.isExternalModuleReference(n.moduleReference)) onSpecifier(n.moduleReference.expression, n, n.isTypeOnly)
      } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || isRequireCall(n))) {
        if (n.arguments[0]) onSpecifier(n.arguments[0], n, false)
      }
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(sf, visit)
  }

  return {
    links: [...links.values()].sort((a, b) => byCode(a.from, b.from) || a.line - b.line || byCode(a.to, b.to)
      || Number(a.typeOnly ?? false) - Number(b.typeOnly ?? false)),
    unresolved: [...unresolved.values()].sort((a, b) => byCode(a.file, b.file) || byCode(a.specifier, b.specifier)),
    sites,
    packages: [...packages.values()].sort((a, b) => byCode(a.file, b.file) || a.line - b.line || byCode(a.package, b.package)
      || Number(a.typeOnly ?? false) - Number(b.typeOnly ?? false)),
  }
}

/** The links whose every site is a call that belongs to a node other than the module node of its file. Call it after the detectors ran. */
export function lazyLinks(links: readonly ImportLink[], sites: ReadonlyMap<ImportLink, ImportSites>, table: NodeTable): Set<ImportLink> {
  const lazy = new Set<ImportLink>()
  for (const link of links) {
    const at = sites.get(link)
    if (!at || at.declared || at.calls.length === 0) continue
    const module = table.moduleOf(link.from)
    if (at.calls.every((call) => table.enclosing(call) !== module)) lazy.add(link)
  }
  return lazy
}

/** The files that run code when they are loaded: the seed and, to a fixed point, every `from` of a load whose `to` runs. `steps` counts the work. */
export function filesThatRun(seed: Iterable<string>, loads: readonly { from: string; to: string }[]): { runs: Set<string>; steps: number } {
  let steps = 0
  const loaders = new Map<string, string[]>()
  for (const { from, to } of loads) {
    steps++
    const list = loaders.get(to)
    if (list) list.push(from)
    else loaders.set(to, [from])
  }
  const runs = new Set(seed)
  const queue = [...runs]
  // each file enters the queue once, and each load is looked at once: when its `to` leaves the queue
  for (let i = 0; i < queue.length; i++) {
    steps++
    for (const from of loaders.get(queue[i]) ?? []) {
      steps++
      if (!runs.has(from)) {
        runs.add(from)
        queue.push(from)
      }
    }
  }
  return { runs, steps }
}

/**
 * The file itself runs code when it is loaded: at least one call or `new`, other than `require(…)` and `import(…)`,
 * belongs to the file's module node. Calls inside anonymous top-level functions belong to it too
 * (`table.enclosing`). Needs only the node table, not the edges. The `import` edge also follows what the file
 * loads (collectEdges); a script is decided on this direct rule alone.
 */
export function runsCodeOnLoad(file: ts.SourceFile, table: NodeTable): boolean {
  const module = table.enclosing(file)
  const visit = (n: ts.Node): boolean => {
    const isCall = ts.isNewExpression(n)
      || (ts.isCallExpression(n) && n.expression.kind !== ts.SyntaxKind.ImportKeyword && !isRequireCall(n))
    if (isCall && table.enclosing(n) === module) return true
    return ts.forEachChild(n, visit) ?? false
  }
  return ts.forEachChild(file, visit) ?? false
}
