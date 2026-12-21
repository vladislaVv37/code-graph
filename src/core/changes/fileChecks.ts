import { byCode } from "../graph/index.js"
import type { Graph } from "../model.js"
import type { NodePairing } from "./pair.js"

/** Files of `after` that `before` does not have (moved files are not new), that are not tests, that no import of another file names as `to` and that hold no node of an entry point. */
export function unimportedNewFiles(after: Graph, pairing: NodePairing): string[] {
  const exclude = new Set(pairing.files.values())
  for (const { from, to } of after.imports) if (from !== to) exclude.add(to)
  const entryNodes = new Set(after.entryPoints.flatMap((entry) => entry.nodes))
  for (const node of after.nodes) if (entryNodes.has(node.id)) exclude.add(node.file)
  return after.files.filter((f) => !f.isTest && !exclude.has(f.path)).map((f) => f.path).sort(byCode)
}

/** The entries of stats.unresolvedImports, each once, by file and specifier. */
export function missingImports(graph: Graph): { file: string; specifier: string }[] {
  const missing = new Map<string, { file: string; specifier: string }>()
  for (const { file, specifier } of graph.stats.unresolvedImports) missing.set(JSON.stringify([file, specifier]), { file, specifier })
  return [...missing.values()].sort((a, b) => byCode(a.file, b.file) || byCode(a.specifier, b.specifier))
}
