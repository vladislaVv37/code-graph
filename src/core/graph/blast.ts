import type {
  BlastNode, BlastOptions, BlastRadius, BlastReport, EntryPoint, GraphEdge, GraphNode, UnresolvedCalls,
} from "../model.js"
import { byCode, type GraphIndex } from "./index.js"

/** Breadth-first distances from the targets along `edges` (to the callers or to the callees); targets are excluded. */
function walk(
  edges: Map<string, GraphEdge[]>, targets: string[], sureOnly: boolean, next: (e: GraphEdge) => string,
): Map<string, number> {
  const distance = new Map<string, number>()
  const seen = new Set(targets)
  let level = targets
  for (let d = 1; level.length > 0; d++) {
    const following: string[] = []
    for (const id of level) {
      for (const edge of edges.get(id) ?? []) {
        if (sureOnly && edge.certainty !== "sure") continue
        const other = next(edge)
        if (seen.has(other)) continue
        seen.add(other)
        distance.set(other, d)
        following.push(other)
      }
    }
    level = following
  }
  return distance
}

function side(
  edges: Map<string, GraphEdge[]>, targets: string[], includeUnsure: boolean, next: (e: GraphEdge) => string,
): BlastNode[] {
  const all = walk(edges, targets, !includeUnsure, next)
  const sure = includeUnsure ? walk(edges, targets, true, next) : all
  const list: BlastNode[] = []
  for (const [id, distance] of all) list.push({ id, distance, viaUnsure: !sure.has(id) })
  return list.sort((a, b) => a.distance - b.distance || byCode(a.id, b.id))
}

function uncountedEntries(index: GraphIndex, radius: BlastRadius): UnresolvedCalls[] {
  const reached = new Set([...radius.targets, ...radius.upstream.map((n) => n.id)])
  return index.graph.unresolved.filter((u) => u.candidates.some((c) => reached.has(c)))
}

export function blastRadius(index: GraphIndex, targets: string[], options: BlastOptions = {}): BlastRadius {
  const includeUnsure = options.includeUnsure ?? true
  for (const id of targets) if (!index.nodeById.has(id)) throw new Error(`Unknown node: ${id}`)
  const roots = [...new Set(targets)]

  const upstream = side(index.inEdges, roots, includeUnsure, (e) => e.from)
  const downstream = side(index.outEdges, roots, includeUnsure, (e) => e.to)

  const inBeam = new Set([...roots, ...upstream.map((n) => n.id), ...downstream.map((n) => n.id)])
  const edges = index.graph.edges.filter(
    (e) => inBeam.has(e.from) && inBeam.has(e.to) && (includeUnsure || e.certainty === "sure"),
  )

  // an entry point is affected through a target or an upstream node; it is "sure" if any such node is sure
  const sureNodes = new Set([...roots, ...upstream.filter((n) => !n.viaUnsure).map((n) => n.id)])
  const affected = new Map<string, boolean>()
  for (const id of [...roots, ...upstream.map((n) => n.id)]) {
    for (const entry of index.entryPointsByNode.get(id) ?? []) {
      affected.set(entry.id, (affected.get(entry.id) ?? false) || sureNodes.has(id))
    }
  }
  const entryPoints = [...affected]
    .map(([id, sure]) => ({ id, viaUnsure: !sure }))
    .sort((a, b) => byCode(a.id, b.id))

  const isTest = (id: string) => index.fileByPath.get(index.nodeById.get(id)!.file)?.isTest ?? false
  const tests = upstream.filter((n) => isTest(n.id))
  const functions = upstream.filter((n) => !isTest(n.id))

  const radius: BlastRadius = {
    targets, upstream, downstream, entryPoints, edges,
    summary: {
      entryPoints: entryPoints.length,
      functions: functions.length,
      tests: tests.length,
      uses: downstream.length,
      unsureEntryPoints: entryPoints.filter((e) => e.viaUnsure).length,
      unsureFunctions: functions.filter((n) => n.viaUnsure).length,
      notCounted: 0,
    },
  }
  radius.summary.notCounted = uncountedEntries(index, radius).reduce((sum, u) => sum + u.sites.length, 0)
  return radius
}

export function blastReport(index: GraphIndex, radius: BlastRadius): BlastReport {
  const ids = [...new Set([...radius.targets, ...radius.upstream.map((n) => n.id), ...radius.downstream.map((n) => n.id)])]
  const nodes = ids.map((id) => index.nodeById.get(id)).filter((n): n is GraphNode => n !== undefined)
  const entryById = new Map<string, EntryPoint>(index.graph.entryPoints.map((e) => [e.id, e]))
  const entryPoints = radius.entryPoints
    .map((e) => entryById.get(e.id))
    .filter((e): e is EntryPoint => e !== undefined)
  return { blast: radius, nodes, entryPoints, unresolved: uncountedEntries(index, radius) }
}
