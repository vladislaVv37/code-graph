import { existsSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import type { ScannedFile } from "./scan.js"

export interface ProgramBundle {
  program: ts.Program
  checker: ts.TypeChecker
  sourceFile(path: string): ts.SourceFile // by ScannedFile.path
  host: ts.ModuleResolutionHost          // the host the program resolved its imports with; resolve module paths with it
}

/** The tool's own compiler settings, used as they are when the project has no config file. */
const TOOL_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  types: [],
}

/**
 * Reads tsconfig.json, else jsconfig.json, from the root. Null when there is none, and when the file cannot be read,
 * has a syntax error or makes the parser throw: such a file is ignored. Never throws. Options the compiler does not
 * know and an `extends` that leads nowhere are not errors here: the options that could be read are kept.
 */
function readOptions(absRoot: string): ts.CompilerOptions | null {
  const name = ["tsconfig.json", "jsconfig.json"].find((n) => existsSync(`${absRoot}/${n}`))
  if (!name) return null
  try {
    const configPath = `${absRoot}/${name}`
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile)
    if (error) return null
    // readDirectory is stubbed: only the options matter, the file list comes from the scan
    const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] }
    return ts.parseJsonConfigFileContent(config ?? {}, host, absRoot, undefined, configPath).options
  } catch {
    return null
  }
}

/**
 * The project's config gives the module resolution settings, `paths`, `baseUrl` and `jsx`; the rest is the
 * tool's own. Whatever the config sets wins. What it leaves unset is filled from the tool's settings, so that a root
 * config that only points at other files (`files: []` with `references`) or only holds `paths` does not drop the
 * compiler to its ES5 library:
 * - `target` ESNext when the config sets neither `target` nor `lib`;
 * - `module` Preserve and `moduleResolution` Bundler when it sets neither of the two (when it sets one, the compiler
 *   derives the other, as it does for the project's own build);
 * - `jsx` Preserve when unset.
 * `types` is not filled: the tool's empty list applies only without a config file, a config file without `types`
 * keeps the compiler's own behaviour.
 */
function withToolDefaults(fromConfig: ts.CompilerOptions): ts.CompilerOptions {
  const o: ts.CompilerOptions = { ...fromConfig }
  if (o.target === undefined && o.lib === undefined) o.target = TOOL_OPTIONS.target
  if (o.module === undefined && o.moduleResolution === undefined) {
    o.module = TOOL_OPTIONS.module
    o.moduleResolution = TOOL_OPTIONS.moduleResolution
  }
  if (o.jsx === undefined) o.jsx = TOOL_OPTIONS.jsx
  return o
}

/**
 * The file uses CommonJS: somewhere in it a call of the identifier `require` (any arguments), a property or element
 * access on the identifier `exports`, or the property access `module.exports`. Runs while the file is parsed (no
 * checker, no parent pointers) and does not throw on a file with syntax errors. The check is by name only, like
 * `isRequireCall` everywhere else in the indexer: a script whose parameter happens to be called `exports` counts too.
 */
export function usesCommonJs(file: ts.SourceFile): boolean {
  const isNamed = (e: ts.Expression, name: string) => ts.isIdentifier(e) && e.escapedText === name
  const visit = (n: ts.Node): boolean => {
    if (ts.isCallExpression(n) && isNamed(n.expression, "require")) return true
    if ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && isNamed(n.expression, "exports")) return true
    if (ts.isPropertyAccessExpression(n) && isNamed(n.expression, "module") && n.name.escapedText === "exports") return true
    return ts.forEachChild(n, visit) ?? false
  }
  return visit(file)
}

/** A path as the file system compares it: forward slashes, lower-cased where file names are not case-sensitive. */
const canonicalPath = (path: string): string => {
  const slashed = path.replace(/\\/g, "/")
  return ts.sys.useCaseSensitiveFileNames ? slashed : slashed.toLowerCase()
}

const DECLARATION_TWINS: Record<string, string[]> = { ts: ["js", "jsx"], mts: ["mjs"], cts: ["cjs"] }

/**
 * The compiler host of the program.
 *
 * A scope of its own: a `.ts`, `.tsx`, `.mts` or `.cts` file that the compiler leaves a script (no `import`,
 * no `export`) and that uses CommonJS is made a module, so that its top-level names are its own. Scripts without these
 * marks keep the shared scope; `.js` files are left to the compiler, which does this by itself.
 *
 * A declaration file whose JavaScript twin is a scanned file does not exist for the compiler: `X.d.ts` when `X.js` or
 * `X.jsx` is scanned, `X.d.mts` when `X.mjs` is, `X.d.cts` when `X.cjs` is. Module resolution then falls through to the
 * JavaScript source, so imports of it and calls into it reach the project file. Other declaration files are untouched.
 */
function createHost(options: ts.CompilerOptions, files: readonly ScannedFile[]): ts.CompilerHost {
  const host = ts.createCompilerHost(options)
  const scanned = new Set(files.map((f) => canonicalPath(f.abs)))
  const baseExists = host.fileExists
  host.fileExists = (fileName) => {
    const declaration = /\.d\.([cm]?ts)$/i.exec(fileName)
    if (declaration) {
      const stem = canonicalPath(fileName.slice(0, declaration.index))
      const twins = DECLARATION_TWINS[declaration[1].toLowerCase()]
      if (twins.some((ext) => scanned.has(`${stem}.${ext}`))) return false
    }
    return baseExists.call(host, fileName)
  }
  const base = host.getSourceFile
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreate) => {
    const given = typeof languageVersionOrOptions === "object" ? languageVersionOrOptions : { languageVersion: languageVersionOrOptions }
    return base.call(host, fileName, {
      ...given,
      setExternalModuleIndicator: (file: ts.SourceFile) => {
        given.setExternalModuleIndicator?.(file)
        // an internal field; `true` is what `moduleDetection: "force"` sets
        const f = file as ts.SourceFile & { externalModuleIndicator?: unknown }
        if (!f.externalModuleIndicator && !file.isDeclarationFile && /\.[cm]?tsx?$/.test(file.fileName) && usesCommonJs(file)) {
          f.externalModuleIndicator = true
        }
      },
    }, onError, shouldCreate)
  }
  return host
}

export function createProgramBundle(rootDir: string, files: ScannedFile[]): ProgramBundle {
  const absRoot = resolve(rootDir).replace(/\\/g, "/")
  const fromConfig = readOptions(absRoot)
  const base: ts.CompilerOptions = fromConfig === null ? TOOL_OPTIONS : withToolDefaults(fromConfig)
  const options: ts.CompilerOptions = { ...base, allowJs: true, checkJs: false, noEmit: true, skipLibCheck: true }
  const host = createHost(options, files)
  const program = ts.createProgram({ rootNames: files.map((f) => f.abs), options, host })
  const absByPath = new Map(files.map((f) => [f.path, f.abs]))
  return {
    program,
    host,
    checker: program.getTypeChecker(),
    sourceFile(path) {
      const abs = absByPath.get(path)
      const sf = abs === undefined ? undefined : program.getSourceFile(abs)
      if (!sf) throw new Error(`File is not in the program: ${path}`)
      return sf
    },
  }
}
