import { blastSummary } from "../graph/blast.js"
import { analysisWarnings } from "../graph/diagnostics.js"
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

  // Parser recovery can invent or lose imports. Check the same intact files on both sides.
  const broken = new Set([...(before?.stats.syntaxErrors ?? []), ...(after.stats.syntaxErrors ?? [])].map(e => e.file))
  const oldCycle = new Map<string, number>()
  const oldImports = new Set<string>()
  if (before && diff) {
    const moved = diff.pairing.files
    importCycles(before, broken).forEach((cycle, i) => {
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
  append(importCycles(after, broken).map(({ files, links }) => {
    const first = oldCycle.get(files[0])
    const old = first !== undefined && files.every(file => oldCycle.get(file) === first)
    const newLinks = before ? links.filter(link => !oldImports.has(pairKey(link.from, link.to))) : []
    return { kind: "cycle", state: state(old), files, links, newLinks }
  }))

  if (rules) {
    const earlier = new Set(before ? layerBreaches(before, rules).map(breachKey) : [])
    append(layerBreaches(after, rules).filter(b => !broken.has(b.from) && (!b.to || !broken.has(b.to)))
      .map(b => ({ kind: "layer", state: state(earlier.has(breachKey(b))), ...b })))
  }

  const uncalled = new Set(before ? findNoCallers(buildIndex(before)).map(item => item.node) : [])
  // A lost caller in a partial file is not evidence that its target, or the target's owner, lost its last caller.
  const uncertain = new Set<string>()
  if (before && diff && broken.size) {
    const invalid = new Set(before.nodes.filter(n => broken.has(n.file)).map(n => n.id))
    for (const edge of before.edges) {
      if (!invalid.has(edge.from)) continue
      const paired = diff.pairing.after(edge.to)
      let node = paired && index.nodeById.get(paired.after)
      while (node && !uncertain.has(node.id)) {
        uncertain.add(node.id)
        node = node.parent ? index.nodeById.get(node.parent) : undefined
      }
    }
  }
  const current = findNoCallers(index).filter(item => !uncertain.has(item.node) && !broken.has(index.nodeById.get(item.node)!.file))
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
      if (added.has(file) && !broken.has(file)) findings.push({ kind: "unimported-file", state: "new", file })
    }
  }
  const missing = new Set(before ? missingImports(before).map(m => pairKey(m.file, m.specifier)) : [])
  append(missingImports(after).filter(item => !broken.has(item.file)).map(item => ({
    kind: "missing-import", state: state(missing.has(pairKey(item.file, item.specifier))), ...item,
  })))

  return {
    schemaVersion: SCHEMA_VERSION, base, graph: after.generatedAt,
    nodes, files: diff?.files ?? [], edges: diff?.edges ?? { added: [], removed: [] },
    entryPoints: diff?.entryPoints ?? { added: [], changed: [], removed: [] },
    affected: targets.length ? blastSummary(index, targets) : null,
    findings, layers: rules ? layerSizes(after, rules) : null,
    warnings: [...warnings, ...analysisWarnings(after), ...(before ? analysisWarnings(before, true) : [])],
  }
}
