import ts from "typescript"
import { decodeText, viewKey } from "../view/disk.js"
import type { ProjectView } from "../view/types.js"
import type { ScannedFile } from "./scan.js"

export interface ProgramBundle {
  program: ts.Program
  checker: ts.TypeChecker
  sourceFile(path: string): ts.SourceFile // by ScannedFile.path
  host: ts.ModuleResolutionHost          // the host the program resolved its imports with; resolve module paths with it
  view: ProjectView                      // the view the program read the project through; ask it, not the disk
}

/** The tool's own compiler settings, used as they are when the project has no config file. */
const TOOL_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  types: [],
}

/** The compiler and the config parser must resolve paths through the same view. */
const viewReads = (view: ProjectView) => ({
  realpath: (path: string) => view.realpath?.(path) ?? path,
  readFile: (fileName: string): string | undefined => {
    const bytes = view.readFile(fileName)
    return bytes === undefined ? undefined : decodeText(bytes)
  },
  fileExists: (fileName: string): boolean => view.fileExists(fileName),
  directoryExists: (directoryName: string): boolean => view.dirExists(directoryName),
})

/**
 * Reads tsconfig.json, else jsconfig.json, from the root. Null when there is none, and when the file cannot be read,
 * has a syntax error or makes the parser throw: such a file is ignored. Never throws. Options the compiler does not
 * know and an `extends` that leads nowhere are not errors here: the options that could be read are kept.
 */
export function readOptions(view: ProjectView): ts.CompilerOptions | null {
  const absRoot = view.root
  const name = ["tsconfig.json", "jsconfig.json"].find((n) => view.fileExists(`${absRoot}/${n}`))
  if (!name) return null
  try {
    const configPath = `${absRoot}/${name}`
    const reads = viewReads(view)
    const { config, error } = ts.readConfigFile(configPath, reads.readFile)
    if (error) return null
    // readDirectory is stubbed: only the options matter, the file list comes from the scan;
    // the view's reads go along, so that an `extends` chain is read from the same state as the project
    const host: ts.ParseConfigHost = { ...ts.sys, ...reads, readDirectory: () => [] }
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

const DECLARATION_TWINS: Record<string, string[]> = { ts: ["js", "jsx"], mts: ["mjs"], cts: ["cjs"] }

/** The compiler and the import pass probe many of the same paths. A new host starts with empty caches. */
function cacheProbe(probe: (path: string) => boolean) {
  const seen = new Map<string, boolean>()
  return (path: string) => {
    let found = seen.get(path)
    if (found === undefined) {
      found = probe(path)
      seen.set(path, found)
    }
    return found
  }
}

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
 *
 * Files are read, files and folders found and folders listed through the view (the compiler's own library files too),
 * so that an earlier state of the folder is read as that state.
 */
function createHost(options: ts.CompilerOptions, files: readonly ScannedFile[], view: ProjectView): ts.CompilerHost {
  const host = ts.createCompilerHost(options)
  const reads = viewReads(view)
  host.realpath = reads.realpath
  // Parse the same text the scan hashed. Libraries, configs and other inputs still go through the view.
  const scanned = new Map(files.map(f => [viewKey(f.abs), f.text]))
  host.readFile = fileName => scanned.get(viewKey(fileName)) ?? reads.readFile(fileName)
  host.directoryExists = cacheProbe(reads.directoryExists)
  // the compiler lists the type packages under `typeRoots` with it. As `ts.sys` does, a link to a folder counts
  // (pnpm links the packages of `node_modules/@types`), and the names are sorted
  host.getDirectories = (path) => (view.readDir(path) ?? [])
    .filter((e) => e.kind === "dir" || (e.kind === "other" && view.dirExists(`${path.replace(/[\\/]+$/, "")}/${e.name}`)))
    .map((e) => e.name)
    .sort()
  const baseExists = reads.fileExists
  host.fileExists = cacheProbe((fileName) => {
    const declaration = /\.d\.([cm]?ts)$/i.exec(fileName)
    if (declaration) {
      const stem = viewKey(fileName.slice(0, declaration.index))
      const twins = DECLARATION_TWINS[declaration[1].toLowerCase()]
      if (twins.some((ext) => scanned.has(`${stem}.${ext}`))) return false
    }
    return baseExists(fileName)
  })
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

/** A walk deeper than this from a file marks the start of the chain that overflowed the loader. */
const DEEP_CHAIN = 500

/**
 * The project path of the file the deepest import chain starts at: the files are walked in the order of the root
 * names, depth-first, with an explicit stack (the walk must not overflow where the loader did) and one visited set;
 * the first file whose walk goes deeper than `DEEP_CHAIN` is the start. When none does, the first file.
 */
function deepChainStart(files: readonly ScannedFile[], options: ts.CompilerOptions, host: ts.CompilerHost): string {
  const visited = new Set<string>()
  for (const file of files) {
    const stack: { fileName: string; depth: number }[] = [{ fileName: file.abs, depth: 1 }]
    while (stack.length > 0) {
      const { fileName, depth } = stack.pop()!
      const key = viewKey(fileName)
      if (visited.has(key)) continue
      visited.add(key)
      if (depth > DEEP_CHAIN) return file.path
      const text = host.readFile(fileName)
      if (text === undefined) continue
      // JavaScript imports too: the loader follows `require` in .js files
      for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
        const resolved = ts.resolveModuleName(imported.fileName, fileName, options, host).resolvedModule
        if (resolved) stack.push({ fileName: resolved.resolvedFileName, depth: depth + 1 })
      }
    }
  }
  return files[0].path
}

export function createProgramBundle(view: ProjectView, files: ScannedFile[]): ProgramBundle {
  const fromConfig = readOptions(view)
  const base: ts.CompilerOptions = fromConfig === null ? TOOL_OPTIONS : withToolDefaults(fromConfig)
  const options: ts.CompilerOptions = { ...base, allowJs: true, checkJs: false, noEmit: true, skipLibCheck: true }
  const host = createHost(options, files, view)
  let program: ts.Program
  try {
    program = ts.createProgram({ rootNames: files.map((f) => f.abs), options, host })
  } catch (error) {
    // the loader follows imports by recursion: a long enough chain of files overflows the stack
    if (!(error instanceof RangeError) || !/call stack/i.test(error.message)) throw error
    const start = deepChainStart(files, options, host)
    throw new Error(`The import chain that starts at ${start} is too deep for the TypeScript loader: more than about 1,000 files, each importing the next. Shorten the chain or leave a part of it out with --ignore.`, { cause: error })
  }
  const absByPath = new Map(files.map((f) => [f.path, f.abs]))
  return {
    program,
    host,
    view,
    checker: program.getTypeChecker(),
    sourceFile(path) {
      const abs = absByPath.get(path)
      const sf = abs === undefined ? undefined : program.getSourceFile(abs)
      if (!sf) throw new Error(`File is not in the program: ${path}`)
      return sf
    },
  }
}
