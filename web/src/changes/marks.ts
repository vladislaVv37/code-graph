import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { ChangeReport } from "../../../src/core/model.js"

export interface NodeMark { status?: "added" | "changed" | "rewired" | "moved"; noCallers?: "sure" | "unsure" }
export interface FileMark { added: number; changed: number; alert: boolean }   // changed counts "changed" and "rewired"
export interface Marks {
  nodes: Map<string, NodeMark>                    // by the id in the current graph
  files: Map<string, FileMark>                    // by path; only files with something to show
  alertLinks: { from: string; to: string }[]      // file pairs, importer first
  addedEdges: Set<string>                         // `${from}->${to}` of report.edges.added
  order: string[]                                 // the nodes of the view "Changes", in its order
}

// A click on the canvas reuses the same marks. Neither an old index nor an earlier comparison keeps its maps alive.
const cached = new WeakMap<GraphIndex, WeakMap<ChangeReport, Marks>>()

export function marksOf(report: ChangeReport, index: GraphIndex): Marks {
  let reports = cached.get(index)
  if (!reports) cached.set(index, reports = new WeakMap())
  const found = reports.get(report)
  if (found) return found

  const nodes = new Map<string, NodeMark>()
  const files = new Map<string, FileMark>()
  const fileMark = (path: string) => {
    let mark = files.get(path)
    if (!mark) files.set(path, mark = { added: 0, changed: 0, alert: false })
    return mark
  }
  const alertLinks: Marks["alertLinks"] = []
  const linked = new Set<string>()
  const involved = new Set<string>()
  for (const finding of report.findings) {
    if (finding.state === "old") continue
    switch (finding.kind) {
      case "no-callers":
        nodes.set(finding.node, { noCallers: finding.certainty })
        involved.add(finding.node)
        break
      case "layer":
        fileMark(finding.from).alert = true
        for (const edge of finding.edges) involved.add(edge.from)
        break
      case "missing-import":
        fileMark(finding.file).alert = true
        break
      case "cycle":
        for (const file of finding.files) fileMark(file).alert = true
        for (const { from, to } of report.base ? finding.newLinks : finding.links) {
          const pair = from + "\0" + to
          if (linked.has(pair)) continue
          linked.add(pair)
          alertLinks.push({ from, to })
        }
    }
  }

  // Six buckets keep report order within each group, without sorting all the changes on a large project.
  const buckets = Array.from({ length: 6 }, () => [] as string[])
  const rank = { added: 0, changed: 1, rewired: 2 }
  for (const { status, id } of report.nodes) {
    if (status === "removed") continue
    nodes.set(id, { ...nodes.get(id), status })
    const node = index.nodeById.get(id)
    if (!node || status === "moved") continue
    const file = fileMark(node.file)
    if (status === "added") file.added++
    else file.changed++
    const first = involved.has(id) || file.alert
    buckets[(first ? 0 : 3) + rank[status]].push(id)
  }
  const addedEdges = new Set(report.edges.added.map(edge => `${edge.from}->${edge.to}`))
  const marks = { nodes, files, alertLinks, addedEdges, order: buckets.flat() }
  reports.set(report, marks)
  return marks
}
