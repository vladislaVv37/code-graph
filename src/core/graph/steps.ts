import type { EdgeKind, GraphEdge, GraphNode, TrailStart, TrailStep } from "../model.js"
import { byCode, type GraphIndex } from "./index.js"

const priority: Record<EdgeKind, number> = { call: 0, ref: 1, import: 2, read: 3 }

export function inSourceOrder(a: GraphEdge, b: GraphEdge) {
  return a.lines[0] - b.lines[0] || priority[a.kind] - priority[b.kind] ||
    byCode(a.certainty, b.certainty) || byCode(a.to, b.to) || byCode(a.reason ?? "", b.reason ?? "")
}

export function isTestNode(index: GraphIndex, id: string): boolean {
  const node = index.nodeById.get(id)
  if (!node) throw new Error("Unknown node: " + id)
  return index.fileByPath.get(node.file)?.isTest ?? false
}

/** A data read can explain a dependency in a blast path. It does not execute the defining module again. */
export function outgoing(index: GraphIndex, id: string, sureOnly: boolean, tests: boolean, reads: boolean): GraphEdge[] {
  return (index.outEdges.get(id) ?? []).filter(e => (reads || e.kind !== "read") && (!sureOnly || e.certainty === "sure")
    && (tests || !isTestNode(index, e.to))).sort(inSourceOrder)
}

export function via(edge: GraphEdge | null): TrailStep["via"] {
  return edge && { kind: edge.kind, certainty: edge.certainty, ...(edge.reason && { reason: edge.reason }), line: edge.lines[0] }
}

export function stepNodes(index: GraphIndex, steps: readonly { id: string }[]): GraphNode[] {
  return [...new Set(steps.map(s => s.id))].map(id => index.nodeById.get(id)!)
}

export function startOf(index: GraphIndex, start: TrailStart | string[] | string): TrailStart {
  if (typeof start === "string") {
    const entry = index.graph.entryPoints.find(e => e.id === start)
    if (entry) return { entryPoint: entry.id, nodes: [...entry.nodes] }
  }
  const input = typeof start === "string" ? { nodes: [start] } : Array.isArray(start) ? { nodes: start } : start
  for (const id of input.nodes) if (!index.nodeById.has(id)) throw new Error("Unknown node: " + id)
  return { ...input, nodes: [...new Set(input.nodes)] }
}

export function limit(value: number | undefined, fallback: number, name: string, min = 0) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`${name} must be an integer of at least ${min}.`)
  return value
}
