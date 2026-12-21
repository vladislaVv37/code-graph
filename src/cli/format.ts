import { baseLong, cycleRing, earlierPlace, findingLabel, layerDetail, nodeTitle } from "../core/changes/titles.js"
import { byCode } from "../core/graph/index.js"
import type { BlastReport, ChangeReport, FileChange, Finding, Graph, NodeChange } from "../core/model.js"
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

const SECTION_LIMIT = 20
const NODE_ORDER: NodeChange["status"][] = ["added", "changed", "rewired", "moved", "removed"]
const FILE_ORDER: FileChange["status"][] = ["added", "changed", "moved", "removed", "unread", "read"]
const MARK = { added: "+", changed: "~", rewired: "~", moved: "→", removed: "−" }

type Row = { mark: string; label: string; detail?: string; extra?: string[] }

export function formatChanges(report: ChangeReport, graph: Graph, m: Messages, options: { all: boolean; inGit: boolean }): string {
  const c = m.changes
  const nodes = new Map(graph.nodes.map(n => [n.id, n]))
  const entries = new Map(graph.entryPoints.map(e => [e.id, e]))
  const { all } = options
  const { base, affected } = report
  const lines: (string | Row)[] = [base ? baseLong(base, m) : c.nothingToCompare(options.inGit, report.warnings.length > 0)]
  if (base) {
    const counts: string[] = [], files: string[] = []
    for (const status of NODE_ORDER) {
      const n = report.nodes.filter(node => node.status === status).length
      if (n) counts.push(`${c.status[status]} ${n}`)
    }
    for (const status of FILE_ORDER) {
      const n = report.files.filter(file => file.status === status).length
      if (n) files.push(`${n} ${c.fileStatus[status]}`)
    }
    lines.push((counts.join(" · ") || c.noChange) + (files.length ? "      " + c.files(files.join(", ")) : ""))
  }
  if (affected) lines.push(c.affected(affected.entryPoints, affected.functions, affected.tests))
  for (const warning of report.warnings) lines.push(c.warning(warning))

  function section(title: string, rows: Row[]) {
    lines.push("", title)
    const count = all ? rows.length : Math.min(SECTION_LIMIT, rows.length)
    for (let i = 0; i < count; i++) lines.push(rows[i])
    if (rows.length > count) lines.push("  " + c.more(rows.length - count))
  }

  function findingRows(findings: Finding[]): Row[] {
    const rows: Row[] = []
    let folded = 0
    for (const finding of findings) {
      const label = findingLabel(finding, m)
      switch (finding.kind) {
        case "cycle":
          rows.push({ mark: "!", label, detail: cycleRing(finding).join(" → "),
            extra: finding.newLinks.map(link => c.newImport(`${link.from}:${link.line}`)) })
          break
        case "layer":
          rows.push({ mark: "!", label, detail: `${finding.fromLayer} → ${finding.toLayer}   ${layerDetail(finding, m)}` })
          break
        case "no-callers": {
          if (!all && finding.certainty === "unsure") { folded++; break }
          const node = nodes.get(finding.node)!
          rows.push({ mark: "∅", label, detail: `${nodeTitle(node, m)}   ${node.file}:${node.startLine}` })
          break
        }
        case "unimported-file":
          rows.push({ mark: "∅", label, detail: finding.file })
          break
        case "missing-import":
          rows.push({ mark: "!", label, detail: c.imports(finding.file, finding.specifier) })
          break
      }
    }
    if (folded) rows.push({ mark: "∅", label: c.possiblyUnused(folded), detail: c.listAll })
    return rows
  }

  const fresh = report.findings.filter(f => f.state !== "old")
  section(c.findings(fresh.length, !!base), findingRows(fresh))
  for (const status of NODE_ORDER) {
    const rows: Row[] = []
    for (const change of report.nodes) {
      if (change.status !== status) continue
      const node = status === "removed" ? change.node! : nodes.get(change.id)!
      let detail = status === "removed" ? `${node.file} (${c.wasLine(node.startLine)})` : `${node.file}:${node.startLine}`
      if (status === "moved") detail += ` (${c.was(earlierPlace(change, node.file))})`
      rows.push({ mark: MARK[status], label: nodeTitle(node, m), detail })
    }
    if (rows.length) section(c.status[status], rows)
  }
  const ep: Row[] = []
  for (const status of ["added", "changed"] as const) {
    for (const id of report.entryPoints[status]) ep.push({ mark: MARK[status], label: entries.get(id)!.label })
  }
  for (const entry of report.entryPoints.removed) ep.push({ mark: MARK.removed, label: entry.label })
  if (ep.length) section(c.entries, ep)

  const old = report.findings.filter(f => f.state === "old")
  if (old.length) {
    if (all) section(c.already, findingRows(old))
    else {
      const counts = new Map<Finding["kind"], number>()
      for (const { kind } of old) counts.set(kind, (counts.get(kind) ?? 0) + 1)
      lines.push("", `${c.already}: ${[...counts].map(([kind, n]) => c.oldCount(kind, n)).join(", ")} (${c.listAll})`)
    }
  }
  lines.push("", report.layers ? c.layerCount(report.layers.length) : c.noLayerRules)
  if (!base) lines.push(c.saveHint)

  const width = lines.reduce((max, row) => typeof row === "string" ? max : Math.max(max, row.label.length), 0)
  return lines.map(row => {
    if (typeof row === "string") return row
    let text = `  ${row.mark} ${row.label}`
    if (row.detail) text += " ".repeat(width + 3 - row.label.length) + row.detail
    for (const extra of row.extra ?? []) text += "\n" + " ".repeat(width + 7) + extra
    return text
  }).join("\n")
}
