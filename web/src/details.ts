// What the code panel and the header show about a node and the index, apart from the canvas. A plain module: no React
// and no DOM, so the tests load it in Node.
import { byCode, type GraphIndex } from "../../src/core/graph/index.js"
import type { GraphEdge, IndexStats } from "../../src/core/model.js"

/** The warnings of the index health badge: unresolved imports, references that are not nodes, skipped files. */
export function healthWarnings(stats: IndexStats): number {
  return stats.unresolvedImports.length + stats.unlinkedReferences + stats.skippedFiles
}

export interface Neighbour { id: string; name: string; file: string; unsureOnly: boolean }

/**
 * The direct neighbours of a node over every kind of edge: its callers from `inEdges`, its callees from `outEdges`.
 * Each appears once, the node itself is left out, and `unsureOnly` says that every edge between the two is unsure.
 * Ordered by name, then by id.
 */
export function neighbours(index: GraphIndex, id: string): { callers: Neighbour[]; callees: Neighbour[] } {
  const side = (edges: GraphEdge[] | undefined, end: (edge: GraphEdge) => string): Neighbour[] => {
    const found = new Map<string, Neighbour>()
    for (const edge of edges ?? []) {
      const other = end(edge)
      const node = other === id ? undefined : index.nodeById.get(other)
      if (!node) continue
      const unsure = edge.certainty === "unsure"
      const seen = found.get(other)
      if (seen) seen.unsureOnly &&= unsure
      else found.set(other, { id: other, name: node.name, file: node.file, unsureOnly: unsure })
    }
    return [...found.values()].sort((a, b) => byCode(a.name, b.name) || byCode(a.id, b.id))
  }
  return { callers: side(index.inEdges.get(id), (e) => e.from), callees: side(index.outEdges.get(id), (e) => e.to) }
}

/**
 * The places of the calls by name on untyped values that list the node among their candidates (`Graph.unresolved`):
 * one for each site, by file, then by line.
 */
export function notCountedSites(index: GraphIndex, id: string): { file: string; line: number }[] {
  const sites: { file: string; line: number }[] = []
  for (const record of index.graph.unresolved) {
    if (!record.candidates.includes(id)) continue
    for (const site of record.sites) {
      const file = index.nodeById.get(site.from)?.file
      if (file !== undefined) sites.push({ file, line: site.line })
    }
  }
  return sites.sort((a, b) => byCode(a.file, b.file) || a.line - b.line)
}

const DRIVE = /^[A-Za-z]:$/

/**
 * The link that opens a line of a file in VS Code: `vscode://file/` + the absolute path with forward slashes + `:line`.
 * Every segment of the path is percent-encoded; the colon of a drive letter stays.
 */
export function editorLink(root: string, file: string, line: number): string {
  const segments = `${root}/${file}`.replace(/\\/g, "/").split("/").filter((s) => s !== "")
  const path = segments.map((s, at) => (at === 0 && DRIVE.test(s) ? s : encodeURIComponent(s))).join("/")
  return `vscode://file/${path}:${line}`
}

/** The highlight.js language of a file: TypeScript for .ts, .tsx, .mts and .cts, JavaScript for the rest. */
export function codeLanguage(file: string): "typescript" | "javascript" {
  return /\.(ts|tsx|mts|cts)$/.test(file) ? "typescript" : "javascript"
}
