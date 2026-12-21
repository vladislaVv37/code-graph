import { messages } from "../../i18n/index.js"
import type { GraphEdge, Path, PathOptions, PathReport, TrailStart } from "../model.js"
import { analysisWarnings } from "./diagnostics.js"
import type { GraphIndex } from "./index.js"
import { isTestNode, limit, outgoing, startOf, stepNodes, via } from "./steps.js"

/** The incoming edge, not just the previous id, determines how sure this particular route is. */
function reconstruct(end: string, previous: Map<string, GraphEdge | null>): Path {
  const steps = []
  let id = end, unsure = false
  for (;;) {
    const edge = previous.get(id)!
    steps.push({ id, via: via(edge) })
    if (!edge) break
    if (edge.certainty === "unsure") unsure = true
    id = edge.from
  }
  return { found: true, certainty: unsure ? "unsure" : "sure", steps: steps.reverse() }
}

type Endpoint = string | string[] | TrailStart

/** The shortest all-sure path takes precedence over every path relying on an uncertain link. */
export function pathBetween(index: GraphIndex, from: Endpoint, to: Endpoint, options: PathOptions = {}): Path {
  const roots = startOf(index, from).nodes
  const targets = new Set(startOf(index, to).nodes)
  const tests = options.includeTests ?? [...roots, ...targets].some(id => isTestNode(index, id))
  const budget = limit(options.maxVisited, 100_000, "maxVisited", 1)
  for (const root of roots) if (targets.has(root)) return { found: true, certainty: "sure", steps: [{ id: root, via: null }] }

  const search = (sureOnly: boolean): Path => {
    if (roots.length > budget) return { found: false, truncated: true }
    const queue = [...roots]
    const previous = new Map<string, GraphEdge | null>(roots.map(id => [id, null]))
    for (let head = 0; head < queue.length; head++) {
      for (const edge of outgoing(index, queue[head], sureOnly, tests, true)) {
        if (previous.has(edge.to)) continue
        if (previous.size >= budget) return { found: false, truncated: true }
        previous.set(edge.to, edge)
        if (targets.has(edge.to)) return reconstruct(edge.to, previous)
        queue.push(edge.to)
      }
    }
    return { found: false, truncated: false }
  }
  const sure = search(true)
  return sure.found || sure.truncated || options.includeUnsure === false ? sure : search(false)
}

export function pathReport(index: GraphIndex, path: Path): PathReport {
  const warnings = analysisWarnings(index.graph)
  return { path, nodes: path.found ? stepNodes(index, path.steps) : [], note: messages.trail.note,
    ...(warnings.length && { warnings }) }
}
