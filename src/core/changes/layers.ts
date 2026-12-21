import picomatch from "picomatch"
import { messages } from "../../i18n/index.js"
import { byCode } from "../graph/index.js"
import type { Finding, Graph } from "../model.js"

export interface LayerRule { name: string; files: string[]; mayUse: string[]; packages: string[] }
export type LayerBreach = Omit<Extract<Finding, { kind: "layer" }>, "kind" | "state">

export class LayerConfigError extends Error {
  constructor(readonly layer: string, readonly field: string, message: string) { super(message) }
}

/** The value of "layers" in codegraph.config.json. undefined: null (no rules). Anything wrong throws LayerConfigError. */
export function parseLayers(raw: unknown): LayerRule[] | null {
  if (raw === undefined) return null
  const msg = messages.layers
  if (!Array.isArray(raw)) throw new LayerConfigError("", "layers", msg.list)
  const names = new Set<string>()
  const rules: LayerRule[] = []
  for (const [i, value] of raw.entries()) {
    const item: Record<string, unknown> = value && typeof value === "object" && !Array.isArray(value) ? value : {}
    const name = item.name
    if (typeof name !== "string" || !name.trim()) throw new LayerConfigError(`#${i + 1}`, "name", msg.missingName(i + 1))
    if (names.has(name)) throw new LayerConfigError(name, "name", msg.duplicate(name))
    names.add(name)
    const list = (field: string): string[] => {
      const xs = item[field]
      if (xs === undefined) return []
      if (!Array.isArray(xs) || !xs.every(x => typeof x === "string")) {
        throw new LayerConfigError(name, field, msg.strings(name, field))
      }
      return xs
    }
    const rule = { name, files: list("files"), mayUse: list("mayUse"), packages: list("packages") }
    if (!rule.files.length && !rule.packages.length) throw new LayerConfigError(name, "files", msg.empty(name))
    rules.push(rule)
  }
  // A rule may refer to a layer declared farther down the list.
  for (const { name, mayUse } of rules) for (const other of mayUse) {
    if (!names.has(other)) throw new LayerConfigError(name, "mayUse", msg.unknown(name, other))
  }
  return rules
}

function owners(paths: Iterable<string>, rules: readonly LayerRule[], field: "files" | "packages") {
  const masks = rules.map(rule => ({ rule, matches: picomatch(rule[field].filter(Boolean), { dot: true }) }))
  const owners = new Map<string, LayerRule>()
  for (const path of paths) {
    const match = masks.find(mask => mask.matches(path))
    if (match) owners.set(path, match.rule)
  }
  return owners
}

export function layerSizes(graph: Graph, rules: readonly LayerRule[]): { name: string; files: number }[] {
  const counts = new Map<string, number>()
  for (const layer of owners(graph.files.map(f => f.path), rules, "files").values()) {
    counts.set(layer.name, (counts.get(layer.name) ?? 0) + 1)
  }
  return rules.map(({ name }) => ({ name, files: counts.get(name) ?? 0 }))
}

export function layerBreaches(graph: Graph, rules: readonly LayerRule[]): LayerBreach[] {
  const files = owners(graph.files.map(f => f.path), rules, "files")
  const packages = owners(new Set(graph.packageImports.map(p => p.package)), rules, "packages")
  const found = new Map<string, LayerBreach>()
  const breach = (from: string, target: string, kind: "to" | "package") => {
    const a = files.get(from)
    const b = (kind === "to" ? files : packages).get(target)
    if (!a || !b || a === b || a.mayUse.includes(b.name)) return
    const key = JSON.stringify([from, kind, target])
    let item = found.get(key)
    if (!item) {
      item = { fromLayer: a.name, toLayer: b.name, from, [kind]: target, lines: [], edges: [] }
      found.set(key, item)
    }
    return item
  }
  for (const link of graph.imports) if (!link.typeOnly) breach(link.from, link.to, "to")?.lines.push(link.line)
  for (const link of graph.packageImports) if (!link.typeOnly) breach(link.file, link.package, "package")?.lines.push(link.line)
  const nodeFiles = new Map(graph.nodes.map(node => [node.id, node.file]))
  for (const { from, to, certainty, lines } of graph.edges) {
    if (certainty !== "sure") continue
    const a = nodeFiles.get(from)
    const b = nodeFiles.get(to)
    if (a && b && a !== b) breach(a, b, "to")?.edges.push({ from, to, line: lines[0] })
  }
  return [...found.values()].sort((a, b) => byCode(a.from, b.from) || byCode(a.to ?? a.package!, b.to ?? b.package!))
}
