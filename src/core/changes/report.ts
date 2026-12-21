import { blastSummary } from "../graph/blast.js"
import { buildIndex } from "../graph/index.js"
import { SCHEMA_VERSION, type BaseInfo, type ChangeReport, type Finding, type FindingState, type Graph } from "../model.js"
import { importCycles } from "./cycles.js"
import { diffGraphs } from "./diff.js"
import { missingImports, unimportedNewFiles } from "./fileChecks.js"
import { layerBreaches, layerSizes, type LayerBreach, type LayerRule } from "./layers.js"
import { findNoCallers } from "./noCallers.js"

const breachKey = (b: LayerBreach) => JSON.stringify([b.from, b.to, b.package])
const pairKey = (a: string, b: string) => JSON.stringify([a, b])

export function buildReport(before: Graph | null, after: Graph, rules: readonly LayerRule[] | null,
  base: BaseInfo | null, warnings: readonly string[] = []): ChangeReport {
  const index = buildIndex(after)
  const diff = before ? diffGraphs(before, after) : null
  const nodes = diff?.nodes ?? []
  const targets = nodes.filter(n => n.status === "added" || n.status === "changed" || n.status === "rewired").map(n => n.id)
  const findings: Finding[] = []
  const state = (old: boolean): FindingState => !before ? "now" : old ? "old" : "new"
  // Keep the original check order within each group.
  function append(group: Finding[]) {
    for (const item of group) if (item.state !== "old") findings.push(item)
    for (const item of group) if (item.state === "old") findings.push(item)
  }

  const oldCycle = new Map<string, number>()
  const oldImports = new Set<string>()
  if (before && diff) {
    const moved = diff.pairing.files
    importCycles(before).forEach((cycle, i) => {
      for (const file of cycle.files) {
        const path = moved.get(file)
        if (path !== undefined) oldCycle.set(path, i)
      }
    })
    for (const link of before.imports) {
      const from = moved.get(link.from), to = moved.get(link.to)
      if (from !== undefined && to !== undefined) oldImports.add(pairKey(from, to))
    }
  }
  append(importCycles(after).map(({ files, links }) => {
    const first = oldCycle.get(files[0])
    const old = first !== undefined && files.every(file => oldCycle.get(file) === first)
    const newLinks = before ? links.filter(link => !oldImports.has(pairKey(link.from, link.to))) : []
    return { kind: "cycle", state: state(old), files, links, newLinks }
  }))

  if (rules) {
    const earlier = new Set(before ? layerBreaches(before, rules).map(breachKey) : [])
    append(layerBreaches(after, rules).map(b => ({ kind: "layer", state: state(earlier.has(breachKey(b))), ...b })))
  }

  const uncalled = new Set(before ? findNoCallers(buildIndex(before)).map(item => item.node) : [])
  const current = findNoCallers(index)
  for (const certainty of ["sure", "unsure"]) {
    append(current.filter(item => item.certainty === certainty).map(item => {
      const previous = diff?.pairing.before(item.node)
      return { kind: "no-callers", state: state(!!previous && uncalled.has(previous.before)), ...item }
    }))
  }

  if (diff) {
    // A formerly skipped file has no pairing, but its path was already present.
    const added = new Set(diff.files.filter(f => f.status === "added").map(f => f.path))
    for (const file of unimportedNewFiles(after, diff.pairing)) {
      if (added.has(file)) findings.push({ kind: "unimported-file", state: "new", file })
    }
  }
  const missing = new Set(before ? missingImports(before).map(m => pairKey(m.file, m.specifier)) : [])
  append(missingImports(after).map(item => ({
    kind: "missing-import", state: state(missing.has(pairKey(item.file, item.specifier))), ...item,
  })))

  return {
    schemaVersion: SCHEMA_VERSION, base, graph: after.generatedAt,
    nodes, files: diff?.files ?? [], edges: diff?.edges ?? { added: [], removed: [] },
    entryPoints: diff?.entryPoints ?? { added: [], changed: [], removed: [] },
    affected: targets.length ? blastSummary(index, targets) : null,
    findings, layers: rules ? layerSizes(after, rules) : null, warnings: [...warnings],
  }
}
