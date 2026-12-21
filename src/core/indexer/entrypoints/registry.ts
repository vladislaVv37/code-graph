import { byCode } from "../../graph/index.js"
import type { EntryPoint, GraphNode } from "../../model.js"
import type { ImportLink } from "../imports.js"
import { configDetector } from "./config.js"
import { exportsDetector } from "./exports.js"
import { expressDetector } from "./express.js"
import { nextDetector } from "./next.js"
import { scriptsDetector } from "./scripts.js"
import type { DetectorContext, EntryPointDetector } from "./types.js"

export { readPackageJson } from "./packages.js"

/** Express runs first: its claims are made before the other detectors look at the files. */
export const defaultDetectors: EntryPointDetector[] = [expressDetector, nextDetector, scriptsDetector, exportsDetector, configDetector]

/** Files imported by at least one other project file (type-only imports count, a self-import does not). */
export function importedFilesOf(links: readonly ImportLink[]): Set<string> {
  return new Set(links.filter((l) => l.from !== l.to).map((l) => l.to))
}

/** Like `importedFilesOf`, without type-only links: an import of types alone leaves no trace after the build. */
export function valueImportedFilesOf(links: readonly ImportLink[]): Set<string> {
  return importedFilesOf(links.filter((l) => !l.typeOnly))
}

/**
 * Runs the detectors in order. A detector may claim anonymous handlers, which renames the named nodes inside them;
 * node ids returned by earlier detectors are brought up to date. Two entry points with the same kind, label and
 * node set are merged into the first one. Then every id is made unique: in detector order the first holder keeps
 * it, a later one gets `<id>~N` with the smallest N from 2 that no kept entry point came with and none was given.
 * The result is ordered by `id`.
 */
export function runDetectors(ctx: DetectorContext, detectors: EntryPointDetector[]): EntryPoint[] {
  const found: { entry: EntryPoint; nodes: (GraphNode | string)[] }[] = []
  // Give route handlers their stable names first. Configuration must see the final callback names.
  if (!detectors.includes(expressDetector)) ctx.table.claimCallbacks()
  for (const detector of detectors) {
    const entries = detector.detect(ctx)
    const live = new Map(ctx.table.nodes.map((n) => [n.id, n]))
    for (const entry of entries) found.push({ entry, nodes: entry.nodes.map((id) => live.get(id) ?? id) })
    if (detector === expressDetector) ctx.table.claimCallbacks()
  }
  const seen = new Set<string>()
  const out: EntryPoint[] = []
  for (const { entry, nodes } of found) {
    const ids = nodes.map((n) => (typeof n === "string" ? n : n.id))
    const key = JSON.stringify([entry.kind, entry.label, [...new Set(ids)].sort(byCode)])
    if (seen.has(key)) continue
    seen.add(key)
    const changed = ids.some((id, i) => id !== entry.nodes[i])
    out.push(changed ? { ...entry, nodes: ids } : entry)
  }
  // every table keyed by id (blast radius, report, browser) would keep only one of two holders of an id
  const cameWith = new Set(out.map((e) => e.id))
  const given = new Set<string>()
  const free = (id: string) => !cameWith.has(id) && !given.has(id)
  const unique = out.map((entry) => {
    let id = entry.id
    if (given.has(id)) {
      let n = 2
      while (!free(`${entry.id}~${n}`)) n++
      id = `${entry.id}~${n}`
    }
    given.add(id)
    return id === entry.id ? entry : { ...entry, id }
  })
  return unique.sort((a, b) => byCode(a.id, b.id))
}
