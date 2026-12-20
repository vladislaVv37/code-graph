import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Graph, NodeSource } from "./model.js"

/** Current code of a node read from disk; `stale` when the file is gone or no longer matches the indexed hash. */
export function readNodeSource(graph: Graph, rootDir: string, nodeId: string): NodeSource {
  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) throw new Error(`Unknown node: ${nodeId}`)
  const { file, startLine, endLine } = node
  const info = graph.files.find((f) => f.path === file)
  let bytes: Buffer | undefined
  try {
    bytes = readFileSync(join(rootDir, file))
  } catch {
    bytes = undefined
  }
  if (!bytes) return { id: node.id, file, startLine, endLine, code: "", stale: true }
  const stale = createHash("sha1").update(bytes).digest("hex") !== info?.hash
  const lines = bytes.toString("utf8").split(/\r?\n/)
  const code = lines.slice(startLine - 1, endLine).join("\n")
  return { id: node.id, file, startLine, endLine, code, stale }
}
