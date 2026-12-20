import { byCode } from "../core/graph/index.js"
import type { BlastReport, Graph } from "../core/model.js"
import type { Messages } from "../i18n/index.js"

const MAX_CALLERS = 30

/** Text form of a blast report: header per target, summary, entry points, callers by distance. */
export function formatBlast(report: BlastReport, m: Messages): string {
  const { blast } = report
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]))
  const lines: string[] = []
  for (const id of blast.targets) {
    const n = nodeById.get(id)
    if (n) lines.push(`${n.name}  ${n.file}:${n.startLine}-${n.endLine}`)
  }
  const s = blast.summary
  lines.push(m.affected(s.entryPoints, s.functions, s.unsureFunctions))
  if (s.tests > 0) lines.push(m.tests(s.tests))
  lines.push(m.uses(s.uses))
  if (s.notCounted > 0) lines.push(m.notCounted(s.notCounted))

  const unsureEntry = new Set(blast.entryPoints.filter((e) => e.viaUnsure).map((e) => e.id))
  if (report.entryPoints.length > 0) {
    const kindWidth = Math.max(...report.entryPoints.map((e) => e.kind.length))
    lines.push("", `${m.entryPointsTitle}:`)
    for (const e of report.entryPoints) lines.push(`  ${e.kind.padEnd(kindWidth)}  ${e.label}${unsureEntry.has(e.id) ? " ?" : ""}`)
  }

  const callers = [...blast.upstream].sort((a, b) => a.distance - b.distance || byCode(a.id, b.id))
  if (callers.length > 0) {
    const shown = callers.slice(0, MAX_CALLERS)
    const rows = shown.map((c) => {
      const n = nodeById.get(c.id)
      return { distance: String(c.distance), name: n?.name ?? c.id, where: n ? `${n.file}:${n.startLine}` : "", unsure: c.viaUnsure }
    })
    const distWidth = Math.max(...rows.map((r) => r.distance.length))
    const nameWidth = Math.max(...rows.map((r) => r.name.length))
    lines.push(`${m.callersTitle}:`)
    for (const r of rows) {
      lines.push(`  ${r.distance.padStart(distWidth)}  ${r.name.padEnd(nameWidth)}  ${r.where}${r.unsure ? " ?" : ""}`.trimEnd())
    }
    if (callers.length > shown.length) lines.push(`  ${m.moreCallers(callers.length - shown.length)}`)
  }
  return lines.join("\n")
}

/** Index statistics, one "label  value" row each, values aligned. */
export function formatStats(graph: Graph, m: Messages): string {
  const st = graph.stats
  const kinds = Object.entries(st.entryPoints).sort(([a], [b]) => byCode(a, b))
  const entry = kinds.length === 0 ? "0" : kinds.map(([k, n]) => `${k} ${n}`).join(", ")
  const rows: [string, string | number][] = [
    [m.stat.files, st.files],
    [m.stat.nodes, st.nodes],
    [m.stat.sureEdges, st.edges.sure],
    [m.stat.unsureEdges, st.edges.unsure],
    [m.stat.entryPoints, entry],
    [m.stat.dynamicCalls, st.dynamicCalls],
    [m.stat.unresolvedMemberCalls, st.unresolvedMemberCalls],
    [m.stat.unresolvedImports, st.unresolvedImports.length],
    [m.stat.unlinkedReferences, st.unlinkedReferences],
    [m.stat.skippedFiles, st.skippedFiles],
    [m.stat.time, st.durationMs],
  ]
  const width = Math.max(...rows.map(([label]) => label.length))
  return rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join("\n")
}
