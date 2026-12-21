import { messages } from "../../i18n/index.js"
import type { GraphEdge, GraphNode, Trail, TrailOptions, TrailReport, TrailResult, TrailStart, TrailStep } from "../model.js"
import { analysisWarnings } from "./diagnostics.js"
import { effectsOf } from "./effects.js"
import type { GraphIndex } from "./index.js"
import { isTestNode, limit, outgoing, startOf, stepNodes, via } from "./steps.js"

export const DEFAULT_DEPTH = 12
export const DEFAULT_STEPS = 400

interface Frame { parent: number; edges: GraphEdge[]; next: number }

/** A set of node ids propagates a result to every visit, even through a repeat that points ahead or around a cycle. */
function markSpine(steps: TrailStep[], results: TrailResult[]) {
  const primary = results.some(r => r.effect.primary)
  const reached = new Set<string>()
  for (const result of results) if (!primary || result.effect.primary) reached.add(steps[result.step - 1].id)
  const parents = new Map<string, string[]>()
  for (const step of steps) if (step.parent !== null) {
    let list = parents.get(step.id)
    if (!list) parents.set(step.id, list = [])
    list.push(steps[step.parent - 1].id)
  }
  // A Set iterator visits values added during iteration, once each.
  for (const id of reached) for (const parent of parents.get(id) ?? []) reached.add(parent)
  for (const step of steps) step.onSpine = reached.has(step.id)
}

/** Depth first, without using the JS stack. A visit at the depth boundary leaves a later visit free to expand. */
export function trail(index: GraphIndex, input: TrailStart | string[] | string, options: TrailOptions = {}): Trail {
  const start = startOf(index, input)
  const tests = options.includeTests ?? start.nodes.some(id => isTestNode(index, id))
  const maxDepth = limit(options.maxDepth, DEFAULT_DEPTH, "maxDepth")
  const maxSteps = limit(options.maxSteps, DEFAULT_STEPS, "maxSteps", 1)
  const steps: TrailStep[] = []
  const expanded = new Map<string, number>()
  const visits = new Map<string, number[]>()
  const stack: Frame[] = []
  let root = 0, truncated = false
  while (stack.length || root < start.nodes.length) {
    const frame = stack.at(-1)
    if (frame && frame.next === frame.edges.length) { stack.pop(); continue }
    if (steps.length === maxSteps) { truncated = true; break }
    const edge = frame ? frame.edges[frame.next++] : null
    const id = edge ? edge.to : start.nodes[root++]
    const depth = stack.length
    const number = steps.push({ id, depth, parent: frame?.parent ?? null, via: via(edge), effects: [], onSpine: false })
    let seen = visits.get(id)
    if (!seen) visits.set(id, seen = [])
    seen.push(number)
    if (expanded.has(id) || depth >= maxDepth) continue
    const edges = outgoing(index, id, options.includeUnsure === false, tests, false)
    if (edges.length && number === maxSteps) continue
    expanded.set(id, number)
    if (edges.length) stack.push({ parent: number, edges, next: 0 })
  }

  const ignored = new Set(index.graph.settings.trailIgnore)
  const results: TrailResult[] = []
  for (const [id, occurrences] of visits) {
    const number = expanded.get(id)
    const step = number ?? occurrences[0]
    const node = index.nodeById.get(id)!
    const alsoFrom = occurrences.filter(n => n !== step)
    if (!number) {
      truncated = true
      for (const n of occurrences) steps[n - 1].cut = true
    } else {
      for (const n of alsoFrom) steps[n - 1].repeat = number
    }
    const effects = ignored.has(node.file) ? [] : effectsOf(node, index.graph.settings.effects)
    steps[step - 1].effects = effects
    for (const effect of effects) results.push({ step, effect, alsoFrom })
  }
  results.sort((a, b) => a.step - b.step)
  markSpine(steps, results)
  const counts = { steps: steps.length, onSpine: steps.filter(s => s.onSpine).length, results: results.length,
    unsureSteps: steps.filter(s => s.via?.certainty === "unsure").length }
  return { start, steps, results, truncated, counts }
}

/** One-based step numbers on the selected chain, from the entry to the result. */
export function stepChain(steps: readonly TrailStep[], step: number): number[] {
  const chain: number[] = []
  for (let n: number | null = step; n !== null; n = steps[n - 1].parent) chain.push(n)
  return chain.reverse()
}

export function stepDescription(node: GraphNode): string {
  return node.kind === "module" ? messages.changes.module(node.file) : node.doc || node.signature
}

export function trailReport(index: GraphIndex, data: Trail): TrailReport {
  const entryPoint = index.graph.entryPoints.find(e => e.id === data.start.entryPoint)
  const warnings = analysisWarnings(index.graph)
  return { trail: data, nodes: stepNodes(index, data.steps), ...(entryPoint && { entryPoint }), note: messages.trail.note,
    ...(warnings.length && { warnings }) }
}
