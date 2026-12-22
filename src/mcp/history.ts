import { baseName, pairNodes } from "../core/changes/pair.js"
import type { GraphIndex } from "../core/graph/index.js"
import type { GraphNode } from "../core/model.js"
import { short, ToolProblem } from "./problem.js"

interface FormerNode { file: string; name: string; now?: string; ambiguous?: boolean }
type Table = Map<string, FormerNode>

function remember(table: Table, id: string, entry: FormerNode) {
  table.delete(id)
  table.set(id, entry)
  if (table.size > 2_000) table.delete(table.keys().next().value!)
}

export const candidate = (n: GraphNode) => ({ id: n.id, signature: short(n.signature), line: n.startLine })

/** A file target can expand to thousands of nodes. Inspect each selected file once. */
export function namesakes(index: GraphIndex, ids: Iterable<string>) {
  const files = new Map<string, Map<string, GraphNode[]>>()
  for (const id of ids) {
    const node = index.nodeById.get(id)
    if (!node) continue
    if (!files.has(node.file)) files.set(node.file, new Map())
    files.get(node.file)!.set(baseName(node.name), [])
  }
  const result = []
  for (const [file, groups] of files) {
    for (const n of index.nodesByFile.get(file) ?? []) groups.get(baseName(n.name))?.push(n)
    for (const nodes of groups.values()) if (nodes.length > 1) for (const n of nodes) result.push(candidate(n))
  }
  return result
}

export interface Redirect { movedFrom: string; id: string; note: string }
export interface Reuse { id: string; previousNow: string | null; note: string }

/** Keep names and their current destinations, never a chain of old graphs. */
export class IdHistory {
  private gone: Table = new Map()
  private reused: Table = new Map()

  update(previous: GraphIndex, current: GraphIndex) {
    const pairs = pairNodes(previous.graph, current.graph)
    const advance = (node: FormerNode) => {
      if (!node.now) return
      const pair = pairs.after(node.now)
      node.ambiguous ||= pair?.ambiguous
      node.now = pair?.after
      const next = node.now && current.nodeById.get(node.now)
      if (next) { node.file = next.file; node.name = baseName(next.name) }
    }
    // Resolve old aliases against this transition exactly once, even in a swap.
    for (const entry of this.reused.values()) advance(entry)
    for (const [id, entry] of this.gone) {
      advance(entry)
      if (current.nodeById.has(id)) {
        this.gone.delete(id)
        if (entry.now !== id || entry.ambiguous) remember(this.reused, id, entry)
      }
    }
    for (const n of previous.graph.nodes) {
      const pair = pairs.after(n.id)
      if (pair?.after === n.id && !pair.ambiguous) continue
      const entry: FormerNode = { file: n.file, name: baseName(n.name), now: pair?.after, ambiguous: pair?.ambiguous }
      if (current.nodeById.has(n.id)) remember(this.reused, n.id, entry)
      else {
        this.reused.delete(n.id)
        remember(this.gone, n.id, entry)
      }
    }
  }

  /** Reuse notices are consumed only once a complete answer has been delivered. */
  acknowledge(ids: string[]) { for (const id of ids) this.reused.delete(id) }

  resolve(index: GraphIndex, id: string): { id: string; move?: Redirect; reuse?: Reuse } {
    const present = index.nodeById.has(id)
    const former = present ? this.reused.get(id) : this.gone.get(id)
    if (!former) return { id }
    const { file, name, now } = former
    const nodes = index.nodesByFile.get(file) ?? []
    if (former.ambiguous) {
      // Consume this notice only if the client actually receives the alternatives.
      throw new ToolProblem("This id became ambiguous after the index was rebuilt. Check the signatures and lines before choosing an id.",
        { candidates: nodes.filter(n => baseName(n.name) === name).slice(0, 20).map(candidate) }, present ? id : undefined)
    }
    if (present) {
      const end = now ? `is now ${now}.` : "is no longer in the graph."
      return { id, reuse: { id, previousNow: now ?? null,
        note: `After the index was rebuilt, ${id} names a different function. The one it named before ${end}` } }
    }
    if (now) return { id: now, move: { movedFrom: id, id: now, note: `${id} is now ${now}` } }
    throw new ToolProblem("This function is no longer in the index after it was rebuilt. Use find to locate it.",
      { candidates: nodes.filter(n => n.kind !== "module").slice(0, 10).map(candidate) })
  }
}
