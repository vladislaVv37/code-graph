import type { FileView } from "../model.js"
import { byCode, type GraphIndex } from "./index.js"

export function fileView(index: GraphIndex): FileView {
  const entryCount = new Map<string, number>()
  for (const entry of index.graph.entryPoints) entryCount.set(entry.file, (entryCount.get(entry.file) ?? 0) + 1)

  const files = index.graph.files.map((file) => ({
    path: file.path,
    functions: (index.nodesByFile.get(file.path) ?? []).filter((n) => n.kind !== "module").length,
    entryPoints: entryCount.get(file.path) ?? 0,
    isTest: file.isTest,
  }))

  const pairs = new Map<string, { from: string; to: string; count: number; unsureOnly: boolean }>()
  for (const edge of index.graph.edges) {
    const from = index.nodeById.get(edge.from)?.file
    const to = index.nodeById.get(edge.to)?.file
    if (from === undefined || to === undefined || from === to) continue
    const key = `${from}\n${to}`
    const link = pairs.get(key) ?? { from, to, count: 0, unsureOnly: true }
    link.count++
    if (edge.certainty === "sure") link.unsureOnly = false
    pairs.set(key, link)
  }
  const links = [...pairs.values()].sort((a, b) => byCode(a.from, b.from) || byCode(a.to, b.to))
  return { files, links }
}
