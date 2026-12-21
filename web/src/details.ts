// What the code panel and the header show about a node and the index, apart from the canvas. A plain module: no React
// and no DOM, so the tests load it in Node.
import { byCode, displayName, type GraphIndex } from "../../src/core/graph/index.js"
import type { GraphEdge, IndexStats } from "../../src/core/model.js"

/** Dynamic and unresolved method calls have their own counts in the detail list. */
export function healthWarnings(stats: IndexStats): number {
  return stats.unresolvedImports.length + stats.unlinkedReferences + stats.skippedFiles
    + (stats.syntaxErrors?.length ?? 0) + (stats.unmatchedIgnore?.length ?? 0) + (stats.profileFolders?.length ?? 0)
}

/** Keep the file name and the closest folders, even when many paths start with the same long prefix. */
export function pathCaption(path: string, limit: number): string {
  const chars = Array.from(path)
  if (chars.length <= limit) return path
  const parts = path.split("/")
  let tail = parts.pop()!
  if (Array.from(tail).length >= limit - 1) {
    const name = Array.from(tail)
    if (name.length <= limit) return tail
    const end = Math.ceil((limit - 1) / 2)
    return name.slice(0, limit - end - 1).join("") + "…" + name.slice(-end).join("")
  }
  while (parts.length > 1) {
    const next = parts.at(-1)! + "/" + tail
    if (Array.from(next).length + 2 > limit) break
    tail = next
    parts.pop()
  }
  const start = parts[0] + "/"
  return (Array.from(start + tail).length + 2 <= limit ? start : "") + "…/" + tail
}

export interface Neighbour { id: string; name: string; file: string; unsureOnly: boolean; readsData?: true }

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
      else found.set(other, { id: other, name: displayName(node), file: node.file, unsureOnly: unsure,
        ...(edge.kind === "read" && { readsData: true as const }) })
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
