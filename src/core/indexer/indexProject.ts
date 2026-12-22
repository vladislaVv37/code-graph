import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import picomatch from "picomatch"
import ts from "typescript"
import { SCHEMA_VERSION, type Graph, type SyntaxIssue } from "../model.js"
import { diskView } from "../view/disk.js"
import type { ProjectView } from "../view/types.js"
import { collectEdges } from "./edges.js"
import { defaultDetectors, importedFilesOf, runDetectors, valueImportedFilesOf } from "./entrypoints/registry.js"
import { packagesOf } from "./entrypoints/packages.js"
import type { EntryPointDetector } from "./entrypoints/types.js"
import { collectImports, lazyLinks } from "./imports.js"
import { collectNodes } from "./nodes.js"
import { createProgramBundle, usesCommonJs } from "./program.js"
import { normalMask, readProjectConfig } from "./projectConfig.js"
import { createResolver } from "./resolve.js"
import { scanProject } from "./scan.js"

export type IndexStage = "scan" | "program" | "nodes" | "entrypoints" | "edges"
export interface IndexOptions {
  ignore?: string[]
  onProgress?: (stage: IndexStage, paths?: readonly string[]) => void   // scanned paths just before loading TypeScript
  onSource?: (path: string, text: string) => void // scanned sources only, never serialized into the graph
  detectors?: EntryPointDetector[]   // only these run; by default defaultDetectors
  view?: ProjectView                 // what the project is read through; by default the disk under rootDir
}

let toolVersion: string | undefined
/** Version from the tool's own package.json: three folders up from src/core/indexer and from dist/core/indexer. */
export function readToolVersion(): string {
  toolVersion ??= (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version
  return toolVersion
}

export function indexProject(rootDir: string, options: IndexOptions = {}): Graph {
  const startedAt = Date.now()
  const progress = options.onProgress

  progress?.("scan")
  // every read of the project goes through this one view: a read past it would mix the disk into an earlier state
  const view = options.view ?? diskView(rootDir)
  const config = readProjectConfig(view)
  const ignore = (options.ignore ?? []).map(normalMask)
  const detectors = options.detectors ?? defaultDetectors
  const { files, skipped, ...scanNotes } = scanProject(view, config, ignore)
  progress?.("program", files.map(f => f.path))
  const bundle = createProgramBundle(view, files)
  // Keep the parts the parser recovered for navigation and mark the file as unreliable for comparisons.
  const syntaxErrors: SyntaxIssue[] = []
  for (const { path, text } of files) {
    options.onSource?.(path, text)
    const sf = bundle.sourceFile(path)
    for (const error of bundle.program.getSyntacticDiagnostics(sf)) {
      const pos = sf.getLineAndCharacterOfPosition(error.start ?? 0)
      syntaxErrors.push({ file: path, line: pos.line + 1, column: pos.character + 1, code: error.code,
        message: ts.flattenDiagnosticMessageText(error.messageText, " ") })
    }
  }
  progress?.("nodes")
  const table = collectNodes(bundle, files)
  progress?.("entrypoints")
  const imports = collectImports(bundle, files)
  const packages = packagesOf(view, files)
  const tests = new Set(files.filter(f => f.isTest).map(f => f.path))
  // Importing an application from its test harness does not change how the application starts.
  const production = imports.links.filter(link => !tests.has(link.from))
  const responseParameters = new Set<ts.ParameterDeclaration>()
  const entryPoints = runDetectors({
    rootDir, bundle, files, table, resolver: createResolver(bundle, table), config, responseParameters,
    packages, packageJson: packages.all[0].manifest, importedFiles: importedFilesOf(production),
    valueImportedFiles: valueImportedFilesOf(production),
  }, detectors)
  progress?.("edges")
  // after the detectors: a claim of an anonymous handler changes which node holds a call
  const lazy = lazyLinks(imports.links, imports.sites, table)
  // a fresh resolver: detectors may have claimed functions after the first one cached its answers
  // A bare import from another workspace can look external when dependencies have not been installed.
  const localPackages = new Set(packages.all.flatMap(p => typeof p.manifest?.name === "string" ? [p.manifest.name] : []))
  const { edges, unresolved, counters, callSites } = collectEdges(
    bundle, table, createResolver(bundle, table), files, imports.links, imports.sites, lazy, responseParameters, localPackages)
  // after the last claim (the detectors make them): the hashes of claimed nodes and of their outer nodes
  table.finishHashes()
  const { nodes } = table
  const unsure = edges.filter((e) => e.certainty === "unsure").length
  const entryCounts: Record<string, number> = {}
  for (const e of entryPoints) entryCounts[e.kind] = (entryCounts[e.kind] ?? 0) + 1
  const skipEffects = picomatch(config.trailIgnore, { dot: true })

  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: "codegraph", version: readToolVersion(), typescript: ts.version },
    generatedAt: new Date().toISOString(),
    root: resolve(rootDir).replace(/\\/g, "/"),
    files: files.map(({ path, lang, lines, bytes, hash, isTest }) => {
      const sf = bundle.sourceFile(path)
      const script = !ts.isExternalModule(sf) && !usesCommonJs(sf)
      return { path, lang, lines, bytes, hash, isTest, ...(script ? { script: true as const } : {}) }
    }),
    nodes,
    edges,
    entryPoints,
    unresolved,
    stats: {
      ...scanNotes,
      ...(syntaxErrors.length && { syntaxErrors }),
      ...(callSites.length && { callSites }),
      files: files.length,
      skippedFiles: skipped.length,
      nodes: nodes.length,
      edges: { sure: edges.length - unsure, unsure },
      entryPoints: entryCounts,
      dynamicCalls: nodes.reduce((sum, n) => sum + n.dynamicCalls, 0),
      unresolvedMemberCalls: counters.unresolvedMemberCalls,
      unlinkedReferences: counters.unlinkedReferences,
      unresolvedImports: imports.unresolved,
      durationMs: Date.now() - startedAt,
    },
    analysis: { ignore: [...ignore], detectors: detectors.map((d) => d.name) },
    settings: { effects: config.effects, trailIgnore: files.filter(f => skipEffects(f.path)).map(f => f.path) },
    skipped,
    imports: imports.links.map((link) => (lazy.has(link) ? { ...link, lazy: true as const } : { ...link })),
    packageImports: imports.packages,
  }
}
