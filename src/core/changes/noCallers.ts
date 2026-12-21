import type { GraphIndex } from "../graph/index.js"

export interface NoCallers { node: string; certainty: "sure" | "unsure"; reason: "local" | "exported" | "global" | "name-only" | "only-tests" }

export function findNoCallers(index: GraphIndex): NoCallers[] {
  const { graph, nodeById, fileByPath, entryPointsByNode } = index
  const children = new Map<string, string[]>()
  const stack: string[] = []
  for (const { id, parent } of graph.nodes) {
    if (!parent || !nodeById.has(parent)) stack.push(id)
    else {
      const nested = children.get(parent)
      if (nested) nested.push(id)
      else children.set(parent, [id])
    }
  }

  // In depth-first order a family fills one interval. Its first and last incoming
  // non-test callers suffice to tell whether any caller lies outside that interval.
  const candidates = new Set(graph.unresolved.flatMap((u) => u.candidates))
  const families = new Map<string, {
    start: number; end: number; first: number; last: number
    entry: boolean; tests: boolean; byName: boolean; isTest: boolean
  }>()
  const nestedIds: string[] = []
  while (stack.length) {
    const id = stack.pop()!
    const node = nodeById.get(id)!
    if (node.parent) nestedIds.push(id)
    families.set(id, {
      start: families.size, end: families.size, first: Infinity, last: -Infinity,
      entry: entryPointsByNode.has(id), tests: false, byName: candidates.has(id),
      isTest: !!fileByPath.get(node.file)?.isTest,
    })
    for (const child of children.get(id) ?? []) stack.push(child)
  }
  for (const { from, to } of graph.edges) {
    const family = families.get(to)
    const source = families.get(from)
    if (!family || !source) continue
    if (source.isTest) family.tests = true
    else {
      family.first = Math.min(family.first, source.start)
      family.last = Math.max(family.last, source.start)
    }
  }

  // Children finish before their parents, even when graph.nodes has another order.
  for (const id of nestedIds.reverse()) {
    const parent = families.get(nodeById.get(id)!.parent!)
    if (!parent) continue
    const child = families.get(id)!
    parent.end = Math.max(parent.end, child.end)
    parent.first = Math.min(parent.first, child.first)
    parent.last = Math.max(parent.last, child.last)
    parent.entry ||= child.entry
    parent.tests ||= child.tests
    parent.byName ||= child.byName
  }

  const result: NoCallers[] = []
  for (const node of graph.nodes) {
    if (node.member || (node.kind !== "function" && node.kind !== "class")) continue
    const family = families.get(node.id)
    if (!family || family.isTest || family.entry || family.first < family.start || family.last > family.end) continue
    const reason = family.tests ? "only-tests" : family.byName ? "name-only" : node.exported ? "exported"
      : !node.parent && fileByPath.get(node.file)?.script ? "global" : "local"
    result.push({ node: node.id, certainty: reason === "local" ? "sure" : "unsure", reason })
  }
  return result
}
