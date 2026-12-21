import type { GraphIndex } from "../../../src/core/graph/index.js"
import { pathBetween } from "../../../src/core/graph/path.js"
import { stepChain, trail } from "../../../src/core/graph/trail.js"
import type { Path, Trail, TrailResult, TrailStep } from "../../../src/core/model.js"
import type { CanvasState } from "../state.js"

export interface Walk {
  steps: TrailStep[]
  results: TrailResult[]
  path?: Path
  counts?: Trail["counts"]
  truncated: boolean
}

/** Paths use the same step controls and source locations, without implying any off-path effects. */
export function buildWalk(index: GraphIndex, state: CanvasState): Walk {
  const options = { includeUnsure: state.includeUnsure, includeTests: state.hideTests ? false : undefined }
  const from = { nodes: state.selection, entryPoint: state.entryPoint }
  if (!state.pathTo) return trail(index, from, options)
  const path = pathBetween(index, from, state.pathTo, options)
  const steps = path.found ? path.steps.map((step, i) => ({
    ...step, parent: i || null, depth: 0, effects: [], onSpine: true,
  })) : []
  return { path, steps, results: [], truncated: !path.found && path.truncated }
}

export interface Fold { count: number; first: number; secondary: boolean }

/** Group hidden calls under their nearest visible ancestor. Step zero stands for the entry itself. */
export function foldsOf(walk: Walk) {
  const owner = new Map<number, number>()
  const groups = new Map<number, Fold>()
  if (walk.counts?.onSpine) walk.steps.forEach((step, i) => {
    if (step.onSpine) return
    const parent = step.parent ?? 0
    const under = owner.get(parent) ?? parent
    owner.set(i + 1, under)
    const group = groups.get(under) ?? { count: 0, first: i + 1, secondary: false }
    group.count++
    group.secondary ||= !!step.effects.length
    groups.set(under, group)
  })
  return { owner, groups }
}

export function visibleSteps(walk: Walk, owner: Map<number, number>, open: Set<number>) {
  const visible: number[] = []
  for (let i = 1; i <= walk.steps.length; i++) {
    const group = owner.get(i)
    if (group === undefined || open.has(group)) visible.push(i)
  }
  return visible
}

/** Highlight the call out of this step, never the line in its caller. */
export function nextLine(walk: Walk, n: number, visible: number[], result?: TrailResult): number | undefined {
  const { steps } = walk
  if (result) {
    if (n === result.step) return result.effect.lines[0]
    const chain = stepChain(steps, result.step)
    const at = chain.indexOf(n)
    if (at >= 0) return steps[chain[at + 1] - 1].via?.line
  }
  const next = visible[visible.indexOf(n) + 1]
  if (next && steps[next - 1].parent === n) return steps[next - 1].via?.line
  return steps[n - 1].effects[0]?.lines[0]
}
