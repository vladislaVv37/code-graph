import { byCode } from "../graph/index.js"
import type { FileImport, Graph } from "../model.js"

export interface Cycle { files: string[]; links: FileImport[] }

/**
 * Groups of two or more files that import each other in a ring. Imports that are typeOnly or lazy do not count, and neither does
 * an import of a file by itself (`Graph.imports` keeps such a link): it makes no cycle and is not among the links of one. Ordered by the first file.
 */
export function importCycles(graph: Graph, exclude?: ReadonlySet<string>): Cycle[] {
  const links = graph.imports.filter(link => !link.typeOnly && !link.lazy && link.from !== link.to
    && !exclude?.has(link.from) && !exclude?.has(link.to))
  const outgoing = new Map<string, string[]>()
  for (const { from, to } of links) {
    const list = outgoing.get(from)
    if (list) list.push(to)
    else outgoing.set(from, [to])
  }

  // Tarjan's stack of open components and the stack of visits have different lifetimes.
  // A visit ends when its last import is processed, a component only at its root.
  const open: string[] = []
  const active = new Set<string>()
  const order = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: { file: string; targets: string[]; next: number }[] = []
  const visit = (file: string) => {
    low.set(file, order.size)
    order.set(file, order.size)
    open.push(file)
    active.add(file)
    stack.push({ file, targets: outgoing.get(file) ?? [], next: 0 })
  }

  const cycles: Cycle[] = []
  const group = new Map<string, Cycle>()
  for (const start of outgoing.keys()) {
    if (order.has(start)) continue
    visit(start)
    while (stack.length) {
      const frame = stack[stack.length - 1]
      const { file, targets } = frame
      if (frame.next < targets.length) {
        const to = targets[frame.next++]
        if (!order.has(to)) visit(to)
        else if (active.has(to)) low.set(file, Math.min(low.get(file)!, order.get(to)!))
        continue
      }

      stack.pop()
      const parent = stack[stack.length - 1]?.file
      if (parent !== undefined) low.set(parent, Math.min(low.get(parent)!, low.get(file)!))
      if (low.get(file) !== order.get(file)) continue
      const files: string[] = []
      do {
        const member = open.pop()!
        active.delete(member)
        files.push(member)
      } while (files[files.length - 1] !== file)
      if (files.length < 2) continue
      const cycle: Cycle = { files: files.sort(byCode), links: [] }
      cycles.push(cycle)
      for (const member of files) group.set(member, cycle)
    }
  }

  // A single pass preserves the locations of repeated imports in graph order.
  for (const link of links) {
    const cycle = group.get(link.from)
    if (cycle && cycle === group.get(link.to)) cycle.links.push(link)
  }
  return cycles.sort((a, b) => byCode(a.files[0], b.files[0]))
}
