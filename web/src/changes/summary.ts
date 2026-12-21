import { baseShort } from "../../../src/core/changes/titles.js"
import type { ChangeReport } from "../../../src/core/model.js"
import type { Messages } from "../../../src/i18n/index.js"
import type { ChangesState } from "../screen.js"

const newFindings = (report: ChangeReport) => report.findings.reduce((total, f) => total + Number(f.state === "new"), 0)

export function changeCount(report: ChangeReport): number {
  return report.base ? report.nodes.length + newFindings(report) : report.findings.length
}

export function buttonText(changes: ChangesState, m: Messages): string {
  if (!changes.wanted) return m.ui.compare
  if (changes.status === "failed") return m.ui.compareAgain
  const { report } = changes
  if (changes.status !== "ready" || !report) return m.ui.comparing
  return (report.base ? m.ui.changesCount : m.ui.findingsCount)(changeCount(report))
}

export function summaryLines(report: ChangeReport, inGit: boolean, m: Messages): string[] {
  const { base, nodes, affected } = report
  if (!base) return [m.changes.nothingToCompare(inGit, report.warnings.length > 0), m.ui.currentFindings(report.findings.length)]
  const counts = { added: 0, changed: 0, rewired: 0, moved: 0, removed: 0 }
  for (const node of nodes) counts[node.status]++
  const lines = [m.ui.changeSummary(m.changes.since(baseShort(base, m)), counts, newFindings(report))]
  if (affected) lines.push(m.changes.affected(affected.entryPoints, affected.functions, affected.tests))
  return lines
}
