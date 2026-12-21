import type {
  BlastNode, BlastOptions, BlastRadius, BlastReport, EntryPoint, GraphEdge, GraphNode, UnresolvedCalls,
} from "../model.js"
import { analysisWarnings } from "./diagnostics.js"
import { byCode, directImporters, type GraphIndex } from "./index.js"

/** Distances from the selection, including the distinct targets at zero. */
function walk(
  edges: Map<string, GraphEdge[]>, targets: string[], sureOnly: boolean, next: (e: GraphEdge) => string,
) {
  const distance = new Map<string, number>()
  for (const id of targets) distance.set(id, 0)
  let level = targets
  let usedUnsure = false
  for (let d = 1; level.length; d++) {
    const following: string[] = []
    for (const id of level) {
      for (const edge of edges.get(id) ?? []) {
        if (sureOnly && edge.certainty === "unsure") continue
        const other = next(edge)
        if (distance.has(other)) continue
        distance.set(other, d)
        if (edge.certainty === "unsure") usedUnsure = true
        following.push(other)
      }
    }
    level = following
  }
  return { distance, usedUnsure }
}

const from = (edge: GraphEdge) => edge.from
const to = (edge: GraphEdge) => edge.to

function side(all: Map<string, number>, sure: Map<string, number>): BlastNode[] {
  const list: BlastNode[] = []
  for (const [id, distance] of all) if (distance) list.push({ id, distance, viaUnsure: !sure.has(id) })
  return list.sort((a, b) => a.distance - b.distance || byCode(a.id, b.id))
}

function uncountedEntries(index: GraphIndex, reached: { has(id: string): boolean }): UnresolvedCalls[] {
  return index.graph.unresolved.filter(u => u.candidates.some(c => reached.has(c)))
}

function reach(index: GraphIndex, targets: string[], options: BlastOptions) {
  const includeUnsure = options.includeUnsure ?? true
  const roots = [...new Set(targets)]
  for (const id of roots) if (!index.nodeById.has(id)) throw new Error(`Unknown node: ${id}`)

  const up = walk(index.inEdges, roots, !includeUnsure, from)
  const down = walk(index.outEdges, roots, !includeUnsure, to)
  // If every first visit used a sure edge, every reached node already has a sure path.
  const sureUp = up.usedUnsure ? walk(index.inEdges, roots, true, from).distance : up.distance
  const affected = new Map<string, boolean>()
  let tests = 0, unsureFunctions = 0
  for (const [id, distance] of up.distance) {
    const sure = sureUp.has(id)
    if (distance) {
      if (index.fileByPath.get(index.nodeById.get(id)!.file)?.isTest) tests++
      else if (!sure) unsureFunctions++
    }
    for (const entry of index.entryPointsByNode.get(id) ?? []) {
      affected.set(entry.id, sure || affected.get(entry.id) === true)
    }
  }
  const summary: BlastRadius["summary"] = {
    entryPoints: affected.size,
    functions: up.distance.size - roots.length - tests,
    tests,
    uses: down.distance.size - roots.length,
    unsureEntryPoints: [...affected.values()].filter(sure => !sure).length,
    unsureFunctions,
    notCounted: uncountedEntries(index, up.distance).reduce((sum, u) => sum + u.sites.length, 0),
  }
  return { roots, up, sureUp, down, affected, summary, includeUnsure }
}

/** The change report needs just the counts, without sorting paths or collecting the edges for display. */
export function blastSummary(index: GraphIndex, targets: string[], options: BlastOptions = {}): BlastRadius["summary"] {
  return reach(index, targets, options).summary
}

export function blastRadius(index: GraphIndex, targets: string[], options: BlastOptions = {}): BlastRadius {
  const { roots, up, sureUp, down, affected, summary, includeUnsure } = reach(index, targets, options)
  const sureDown = down.usedUnsure ? walk(index.outEdges, roots, true, to).distance : down.distance
  const inBeam = (id: string) => up.distance.has(id) || down.distance.has(id)
  const edges = index.graph.edges.filter(e => inBeam(e.from) && inBeam(e.to) && (includeUnsure || e.certainty === "sure"))
  const entryPoints = [...affected]
    .map(([id, sure]) => ({ id, viaUnsure: !sure }))
    .sort((a, b) => byCode(a.id, b.id))
  return {
    targets, upstream: side(up.distance, sureUp), downstream: side(down.distance, sureDown),
    entryPoints, edges, summary,
  }
}

export function blastReport(index: GraphIndex, radius: BlastRadius): BlastReport {
  const ids = new Set([...radius.targets, ...radius.upstream.map(n => n.id)])
  const unresolved = uncountedEntries(index, ids)
  for (const node of radius.downstream) ids.add(node.id)
  const nodes = [...ids].map((id) => index.nodeById.get(id)).filter((n): n is GraphNode => n !== undefined)
  const entryById = new Map<string, EntryPoint>(index.graph.entryPoints.map((e) => [e.id, e]))
  const entryPoints = radius.entryPoints
    .map((e) => entryById.get(e.id))
    .filter((e): e is EntryPoint => e !== undefined)
  const warnings = analysisWarnings(index.graph)
  const importers = directImporters(index, radius.targets)
  return { blast: radius, nodes, entryPoints, unresolved, ...(warnings.length && { warnings }), ...(importers.length && { importers }) }
}
