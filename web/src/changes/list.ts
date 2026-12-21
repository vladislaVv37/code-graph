import { cycleRing, earlierPlace, findingLabel, layerDetail, nodeTitle } from "../../../src/core/changes/titles.js"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { ChangeReport, EntryPoint, Finding, NodeChange } from "../../../src/core/model.js"
import type { Messages } from "../../../src/i18n/index.js"
import type { Request, ScreenState } from "../screen.js"
import { entryNodes, type CanvasModel } from "../state.js"

export type RowTarget = { node: string } | { files: string[] } | { removed: string } | { entry: string } | null
export interface ListRow { key: string; sign: "+" | "~" | "→" | "−" | "!" | "∅"; tone: "added" | "changed" | "alert" | "plain"; text: string; detail?: string; target: RowTarget }
export interface ListSection {
  key: "findings" | "possibly-unused" | "added" | "changed" | "rewired" | "moved" | "removed" | "entry-points" | "before"
  title: string; rows: ListRow[]; folded: boolean
}

function findingRow(f: Finding, key: string, index: GraphIndex, m: Messages): ListRow {
  const { alert, noCallers, moved } = m.ui.changeSign
  const detail = findingLabel(f, m)
  switch (f.kind) {
    case "cycle": return { key, sign: alert, tone: "alert", text: cycleRing(f).join(` ${moved} `), detail, target: { files: f.files } }
    case "layer": return {
      key, sign: alert, tone: "alert", text: `${f.fromLayer} ${moved} ${f.toLayer}`, detail: layerDetail(f, m),
      target: { files: f.to ? [f.from, f.to] : [f.from] },
    }
    case "missing-import": return {
      key, sign: alert, tone: "alert", text: m.changes.imports(f.file, f.specifier), detail, target: { files: [f.file] },
    }
    case "unimported-file": return { key, sign: noCallers, tone: "plain", text: f.file, detail, target: { files: [f.file] } }
    case "no-callers": {
      const node = index.nodeById.get(f.node)!
      return { key, sign: noCallers, tone: "plain", text: nodeTitle(node, m),
        detail: f.certainty === "sure" ? `${node.file}:${node.startLine}` : detail, target: { node: f.node } }
    }
  }
}

export function listSections(report: ChangeReport, index: GraphIndex, inGit: boolean, m: Messages): { sections: ListSection[]; notes: string[] } {
  const sections: ListSection[] = []
  const add = (key: ListSection["key"], title: string, rows: ListRow[], folded = false) => {
    if (rows.length) sections.push({ key, title, rows, folded })
  }
  const alerts: ListRow[] = [], local: ListRow[] = [], possible: ListRow[] = [], old: ListRow[] = []
  report.findings.forEach((finding, i) => {
    const row = findingRow(finding, String(i), index, m)
    if (finding.state === "old") old.push(row)
    else if (finding.kind === "no-callers" && finding.certainty === "unsure") possible.push(row)
    else if (row.tone === "alert") alerts.push(row)
    else local.push(row)
  })
  const findings = alerts.concat(local)
  add("findings", m.changes.findings(findings.length, false), findings)
  add("possibly-unused", m.changes.possiblyUnused(possible.length), possible, true)

  const sign = m.ui.changeSign
  const groups: Record<NodeChange["status"], ListRow[]> = { added: [], changed: [], rewired: [], moved: [], removed: [] }
  for (const change of report.nodes) {
    const { status, id } = change
    const node = status === "removed" ? change.node! : index.nodeById.get(id)!
    groups[status].push({
      key: id, sign: sign[status], text: nodeTitle(node, m),
      tone: status === "added" ? "added" : status === "changed" || status === "rewired" ? "changed" : "plain",
      detail: status === "moved" ? m.changes.was(earlierPlace(change, node.file)) : node.file,
      target: status === "removed" ? { removed: id } : { node: id },
    })
  }
  for (const status of ["added", "changed", "rewired", "moved", "removed"] as const) {
    add(status, m.ui.sectionTitle(m.changes.status[status], groups[status].length), groups[status])
  }

  const entries: ListRow[] = []
  const current = new Map(index.graph.entryPoints.map(entry => [entry.id, entry]))
  const entryRow = (entry: EntryPoint, status: "added" | "changed" | "removed") => {
    entries.push({
      key: status + ":" + entry.id, sign: sign[status], tone: status === "removed" ? "plain" : status,
      text: `${m.ui.entryKind[entry.kind]} ${entry.label}`, target: status === "removed" ? null : { entry: entry.id },
    })
  }
  for (const id of report.entryPoints.added) entryRow(current.get(id)!, "added")
  for (const id of report.entryPoints.changed) entryRow(current.get(id)!, "changed")
  for (const entry of report.entryPoints.removed) entryRow(entry, "removed")
  add("entry-points", m.ui.sectionTitle(m.changes.entries, entries.length), entries)
  add("before", m.ui.sectionTitle(m.changes.already, old.length), old, true)

  const notes = report.warnings.map(text => m.changes.warning(text))
  if (!report.base) notes.push(m.changes.nothingToCompare(inGit, notes.length > 0))
  if (!report.layers) notes.push(m.changes.noLayerRules)
  return { sections, notes }
}

/** What a click on a row asks of the screen, in order. */
export function rowRequests(screen: ScreenState, model: CanvasModel, target: RowTarget): Request[] {
  if (!target) return []
  if ("removed" in target) return [{ type: "openRemoved", id: target.removed }]
  if ("entry" in target) {
    const nodes = entryNodes(screen.index, target.entry)
    return [{ type: "act", action: { type: "select", ids: nodes } }, { type: "reveal", target: { nodes } }]
  }
  if ("files" in target) {
    const reveal: Request = { type: "reveal", target }
    return screen.canvas.view === "overview" ? [reveal] : [{ type: "act", action: { type: "overview" } }, reveal]
  }
  const drawn = model.nodes.some(node => node.type === "function" && node.id === target.node)
  return [
    { type: "act", action: drawn ? { type: "select", ids: [target.node] } : { type: "showBeam", targets: [target.node] } },
    { type: "reveal", target },
  ]
}
