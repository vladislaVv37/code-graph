import type { Graph, NodeSource } from "./model.js"
import { decodeText, diskView, fileHash, sourceLineBreak } from "./view/disk.js"
import type { ProjectView } from "./view/types.js"

/**
 * Code of a node read through `view` (by default the disk under rootDir): pass the view the graph was indexed with,
 * so that the graph of an earlier state shows its earlier code. `stale` when the file is gone or no longer matches
 * the indexed hash.
 */
export function readNodeSource(graph: Graph, rootDir: string, nodeId: string, view?: ProjectView): NodeSource {
  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error(`Unknown node: ${nodeId}`)
  const { file, startLine, endLine } = node
  const info = graph.files.find((f) => f.path === file)
  const files = view ?? diskView(rootDir)
  const bytes = files.readFile(`${files.root}/${file}`)
  if (!bytes) return { id: node.id, file, startLine, endLine, code: "", stale: true }
  const stale = fileHash(bytes) !== info?.hash
  const lines = decodeText(bytes).split(sourceLineBreak)
  const code = lines.slice(startLine - 1, endLine).join("\n")
  return { id: node.id, file, startLine, endLine, code, stale }
}
