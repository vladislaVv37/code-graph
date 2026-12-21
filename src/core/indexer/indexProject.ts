import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import { SCHEMA_VERSION, type Graph } from "../model.js"
import { diskView } from "../view/disk.js"
import type { ProjectView } from "../view/types.js"
import { collectEdges } from "./edges.js"
import { defaultDetectors, importedFilesOf, readPackageJson, runDetectors, valueImportedFilesOf } from "./entrypoints/registry.js"
import type { EntryPointDetector } from "./entrypoints/types.js"
import { collectImports, lazyLinks } from "./imports.js"
import { collectNodes } from "./nodes.js"
import { createProgramBundle, usesCommonJs } from "./program.js"
import { readProjectConfig } from "./projectConfig.js"
import { createResolver } from "./resolve.js"
import { scanProject } from "./scan.js"

export type IndexStage = "scan" | "program" | "nodes" | "entrypoints" | "edges"
export interface IndexOptions {
  ignore?: string[]
  onProgress?: (stage: IndexStage) => void
  detectors?: EntryPointDetector[]   // only these run; by default defaultDetectors
  view?: ProjectView                 // what the project is read through; by default the disk under rootDir
}

let toolVersion: string | undefined
/** Version from the tool's own package.json: three folders up from src/core/indexer and from dist/core/indexer. */
function readToolVersion(): string {
  toolVersion ??= (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version
  return toolVersion
}

export function indexProject(rootDir: string, options: IndexOptions = {}): Graph {
  const startedAt = Date.now()
  const progress = options.onProgress ?? (() => {})

  progress("scan")
  // every read of the project goes through this one view: a read past it would mix the disk into an earlier state
  const view = options.view ?? diskView(rootDir)
  const config = readProjectConfig(view)
  const ignore = options.ignore ?? []
  const detectors = options.detectors ?? defaultDetectors
  const { files, skipped } = scanProject(view, config, ignore)
  progress("program")
  const bundle = createProgramBundle(view, files)
  progress("nodes")
  const table = collectNodes(bundle, files)
  progress("entrypoints")
  const imports = collectImports(bundle, files)
  const entryPoints = runDetectors({
    rootDir, bundle, files, table, resolver: createResolver(bundle, table), config,
    packageJson: readPackageJson(view), importedFiles: importedFilesOf(imports.links),
    valueImportedFiles: valueImportedFilesOf(imports.links),
  }, detectors)
  progress("edges")
  // after the detectors: a claim of an anonymous handler changes which node holds a call
  const lazy = lazyLinks(imports.links, imports.sites, table)
  // a fresh resolver: detectors may have claimed functions after the first one cached its answers
  const { edges, unresolved, counters } = collectEdges(bundle, table, createResolver(bundle, table), files, imports.links, imports.sites, lazy)
  // after the last claim (the detectors make them): the hashes of claimed nodes and of their outer nodes
  table.finishHashes()
  const { nodes } = table
  const unsure = edges.filter((e) => e.certainty === "unsure").length
  const entryCounts: Record<string, number> = {}
  for (const e of entryPoints) entryCounts[e.kind] = (entryCounts[e.kind] ?? 0) + 1

  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: "codegraph", version: readToolVersion(), typescript: ts.version },
    generatedAt: new Date().toISOString(),
    root: resolve(rootDir).replace(/\\/g, "/"),
    files: files.map(({ path, lang, lines, hash, isTest }) => {
      const sf = bundle.sourceFile(path)
      const script = !ts.isExternalModule(sf) && !usesCommonJs(sf)
      return { path, lang, lines, hash, isTest, ...(script ? { script: true as const } : {}) }
    }),
    nodes,
    edges,
    entryPoints,
    unresolved,
    stats: {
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
    skipped,
    imports: imports.links.map((link) => (lazy.has(link) ? { ...link, lazy: true as const } : { ...link })),
    packageImports: imports.packages,
  }
}
