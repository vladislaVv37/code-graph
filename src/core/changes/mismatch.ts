import { byCode } from "../graph/index.js"
import type { Graph } from "../model.js"

export interface Mismatch { what: "schema" | "tool" | "typescript" | "ignore" | "detectors"; earlier: string; current: string }

const masks = (graph: Graph) => [...new Set(graph.analysis.ignore)].sort(byCode)

export function mismatch(earlier: Graph, current: Graph): Mismatch | null {
  // Older schemas can lack fields used by the remaining checks.
  if (earlier.schemaVersion !== current.schemaVersion) {
    return { what: "schema", earlier: String(earlier.schemaVersion), current: String(current.schemaVersion) }
  }
  if (earlier.tool.version !== current.tool.version) {
    return { what: "tool", earlier: earlier.tool.version, current: current.tool.version }
  }
  if (earlier.tool.typescript !== current.tool.typescript) {
    return { what: "typescript", earlier: earlier.tool.typescript, current: current.tool.typescript }
  }
  for (const what of ["ignore", "detectors"] as const) {
    const a = what === "ignore" ? masks(earlier) : earlier.analysis.detectors
    const b = what === "ignore" ? masks(current) : current.analysis.detectors
    if (a.length !== b.length || a.some((value, i) => value !== b[i])) {
      return { what, earlier: a.join(", "), current: b.join(", ") }
    }
  }
  return null
}
