import { displayName } from "../core/graph/index.js"
import { stepChain, stepDescription } from "../core/graph/trail.js"
import type { Effect, GraphNode, PathReport, TrailReport, TrailStep } from "../core/model.js"
import type { Messages } from "../i18n/index.js"

function stepText(node: GraphNode, via: TrailStep["via"], m: Messages) {
  const how = via ? m.trail.via[via.kind] + " " + (via.certainty === "unsure" ? `? ${via.reason} ` : "") : ""
  const title = displayName(node)
  const description = stepDescription(node)
  return `${how}${title}  ${node.file}:${node.startLine}` + (description === title ? "" : "  " + description)
}

function effectText(effect: Effect, node: GraphNode, m: Messages) {
  const { name, module, lines, count, kind, access } = effect
  const label = m.trail.kind[kind] + (access ? " " + m.trail.access[access] : "")
  return `${label}  ${name} (${module})  ${node.file}:${lines[0]}` + (count > 1 ? "  ×" + count : "")
}

export function formatTrail(report: TrailReport, m: Messages, all = false): string {
  const { trail, nodes, entryPoint, note } = report
  const byId = new Map(nodes.map(n => [n.id, n]))
  const first = entryPoint ?? nodes[0]
  const title = entryPoint?.label ?? (trail.start.nodes.length > 1 ? first.file : displayName(nodes[0]))
  const where = first.file + ":" + ("line" in first ? first.line : first.startLine)
  const out = [m.trail.from(title) + "  " + where, note, m.trail.summary(trail.counts)]
  for (const warning of report.warnings ?? []) out.push(m.changes.warning(warning))
  if (trail.truncated) out.push(m.trail.truncated)
  if (!trail.results.length) out.push(m.trail.empty)
  out.push("")
  const visible = (s: TrailStep) => all || !trail.counts.onSpine || s.onSpine
  const width = String(trail.steps.length).length
  trail.steps.forEach((s, i) => {
    if (!visible(s)) return
    const node = byId.get(s.id)!
    const indent = "  ".repeat(Math.min(s.depth, 18))
    const end = s.repeat ? "  ↩ " + m.trail.repeat(s.repeat) : s.cut ? "  … " + m.trail.cut : ""
    out.push(`${String(i + 1).padStart(width)}  ${indent}${s.depth ? "└─ " : ""}${stepText(node, s.via, m)}${end}`)
    for (const effect of s.effects) out.push(" ".repeat(width + 4) + indent + "▸ " + effectText(effect, node, m))
  })
  const hidden = trail.steps.filter(s => !visible(s)).length
  if (hidden) out.push(m.trail.hidden(hidden) + " " + m.trail.all)
  if (trail.results.length) out.push("", m.trail.results)
  for (const { effect, step, alsoFrom } of trail.results) {
    const s = trail.steps[step - 1]
    if (!visible(s)) continue
    const chain = stepChain(trail.steps, step)
    const unsure = chain.some(n => trail.steps[n - 1].via?.certainty === "unsure")
    out.push("  " + effectText(effect, byId.get(s.id)!, m) + "  " + chain.join(" → ") + (unsure ? " ?" : "")
      + (alsoFrom.length ? `  ${m.trail.also} ${alsoFrom.join(", ")}` : ""))
  }
  return out.join("\n")
}

export function formatPath(report: PathReport, m: Messages): string {
  const { path, nodes, note } = report
  const out = [note, ...(report.warnings ?? []).map(m.changes.warning)]
  if (!path.found) out.push(path.truncated ? m.trail.pathLimit : m.trail.noPath)
  else {
    out.push(path.certainty === "sure" ? m.trail.surePath : m.trail.unsurePath)
    path.steps.forEach(({ via }, i) => {
      const where = via ? `  (${nodes[i - 1].file}:${via.line})` : ""
      out.push(`${i + 1}  ${stepText(nodes[i], via, m)}${where}`)
    })
  }
  return out.join("\n")
}
