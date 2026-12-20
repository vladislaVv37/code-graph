import { statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import ts from "typescript"
import { byCode } from "../graph/index.js"
import { isRequireCall, type NodeTable } from "./nodes.js"
import type { ProgramBundle } from "./program.js"
import type { ScannedFile } from "./scan.js"

export interface ImportLink { from: string; to: string; line: number; typeOnly?: true }     // project file paths
export interface UnresolvedImport { file: string; specifier: string }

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
function isMissingProjectImport(text: string, fromAbs: string, options: ts.CompilerOptions): boolean {
  if (isRelativeSpecifier(text)) return !statSync(resolve(dirname(fromAbs), text), { throwIfNoEntry: false })?.isFile()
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
  return ts.resolveModuleName(literal.text, sf.fileName, options, bundle.host, cache, undefined, mode).resolvedModule?.resolvedFileName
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
      && isMissingProjectImport(literal.text, literal.getSourceFile().fileName, bundle.program.getCompilerOptions())
    missingImports.set(literal, missing)
  }
  return missing
}

/**
 * Imports between project files and the imports of project files that were not found.
 * An import is `import … from`, `import "x"`, `export … from`, `import x = require("x")`, and `require("x")` and
 * `import("x")` with a string literal anywhere in the file; `line` is the line of the statement or call.
 * `import type` and `export type … from` give links with `typeOnly: true`. Every path is resolved with
 * `ts.resolveModuleName` and the options of the program. Links are ordered by `from`, `line`, `to`;
 * unresolved imports by `file`, `specifier`, each pair once.
 * `calls` holds, for a link whose every site is a `require(…)` or `import(…)` call, those calls: whether such a
 * link loads its target when its own file is loaded depends on where the calls stand. A link with an import or
 * export declaration among its sites has no entry.
 */
export function collectImports(bundle: ProgramBundle, files: ScannedFile[]): {
  links: ImportLink[]
  unresolved: UnresolvedImport[]
  calls: Map<ImportLink, ts.CallExpression[]>
} {
  const { program } = bundle
  const pathOf = new Map(files.map((f) => [bundle.sourceFile(f.path), f.path]))
  const links = new Map<string, ImportLink>()
  const calls = new Map<ImportLink, ts.CallExpression[]>()
  const declared = new Set<ImportLink>()
  const unresolved = new Map<string, UnresolvedImport>()

  for (const file of files) {
    const sf = bundle.sourceFile(file.path)
    const onSpecifier = (literal: ts.Expression, at: ts.Node, typeOnly: boolean): void => {
      if (!ts.isStringLiteralLike(literal)) return
      const resolved = resolvedFileOf(literal, bundle)
      if (resolved !== undefined) {
        const target = program.getSourceFile(resolved)
        const to = target && pathOf.get(target)
        if (to === undefined) return   // a package, a declaration file, a JSON file: found, but not a project source
        const line = sf.getLineAndCharacterOfPosition(at.getStart(sf)).line + 1
        const key = `${file.path}\n${to}\n${line}\n${typeOnly}`
        let link = links.get(key)
        if (!link) links.set(key, (link = { from: file.path, to, line, ...(typeOnly ? { typeOnly: true as const } : {}) }))
        if (!ts.isCallExpression(at)) {
          declared.add(link)
          calls.delete(link)
        } else if (!declared.has(link)) calls.set(link, [...(calls.get(link) ?? []), at])
      } else if (isMissingImport(literal, bundle)) {
        unresolved.set(`${file.path}\n${literal.text}`, { file: file.path, specifier: literal.text })
      }
    }
    const visit = (n: ts.Node): void => {
      // `declare module "x" { … }` only describes types
      if (ts.isModuleDeclaration(n) && (ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Ambient)) return
      if (ts.isImportDeclaration(n)) onSpecifier(n.moduleSpecifier, n, n.importClause?.isTypeOnly ?? false)
      else if (ts.isExportDeclaration(n)) {
        if (n.moduleSpecifier) onSpecifier(n.moduleSpecifier, n, n.isTypeOnly)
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
    calls,
  }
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
