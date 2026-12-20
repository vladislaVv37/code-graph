import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import { SCHEMA_VERSION, type Graph } from "../model.js"
import { collectEdges } from "./edges.js"
import { defaultDetectors, importedFilesOf, readPackageJson, runDetectors } from "./entrypoints/registry.js"
import type { EntryPointDetector } from "./entrypoints/types.js"
import { collectImports } from "./imports.js"
import { collectNodes } from "./nodes.js"
import { createProgramBundle } from "./program.js"
import { readProjectConfig } from "./projectConfig.js"
import { createResolver } from "./resolve.js"
import { scanProject } from "./scan.js"

export type IndexStage = "scan" | "program" | "nodes" | "entrypoints" | "edges"
export interface IndexOptions {
  ignore?: string[]
  onProgress?: (stage: IndexStage) => void
  detectors?: EntryPointDetector[]   // only these run; by default defaultDetectors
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
  const config = readProjectConfig(rootDir)
  const { files, skipped } = scanProject(rootDir, config, options.ignore ?? [])
  progress("program")
  const bundle = createProgramBundle(rootDir, files)
  progress("nodes")
  const table = collectNodes(bundle, files)
  progress("entrypoints")
  const imports = collectImports(bundle, files)
  const entryPoints = runDetectors({
    rootDir, bundle, files, table, resolver: createResolver(bundle, table), config,
    packageJson: readPackageJson(rootDir), importedFiles: importedFilesOf(imports.links),
  }, options.detectors ?? defaultDetectors)
  progress("edges")
  // a fresh resolver: detectors may have claimed functions after the first one cached its answers
  const { edges, unresolved, counters } = collectEdges(bundle, table, createResolver(bundle, table), files, imports.links, imports.calls)
  const { nodes } = table
  const unsure = edges.filter((e) => e.certainty === "unsure").length
  const entryCounts: Record<string, number> = {}
  for (const e of entryPoints) entryCounts[e.kind] = (entryCounts[e.kind] ?? 0) + 1

  return {
    schemaVersion: SCHEMA_VERSION,
    tool: { name: "codegraph", version: readToolVersion(), typescript: ts.version },
    generatedAt: new Date().toISOString(),
    root: resolve(rootDir).replace(/\\/g, "/"),
    files: files.map(({ path, lang, lines, hash, isTest }) => ({ path, lang, lines, hash, isTest })),
    nodes,
    edges,
    entryPoints,
    unresolved,
    stats: {
      files: files.length,
      skippedFiles: skipped,
      nodes: nodes.length,
      edges: { sure: edges.length - unsure, unsure },
      entryPoints: entryCounts,
      dynamicCalls: nodes.reduce((sum, n) => sum + n.dynamicCalls, 0),
      unresolvedMemberCalls: counters.unresolvedMemberCalls,
      unlinkedReferences: counters.unlinkedReferences,
      unresolvedImports: imports.unresolved,
      durationMs: Date.now() - startedAt,
    },
  }
}
