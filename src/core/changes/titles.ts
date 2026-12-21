import type { Messages } from "../../i18n/index.js"
import { displayName } from "../graph/index.js"
import type { BaseInfo, Finding, GraphNode, NodeChange } from "../model.js"

/** "2026-12-21 14:30", local time. */
export function shortTime(iso: string): string {
  const date = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const isCommitLabel = (base: Extract<BaseInfo, { kind: "git" }>) => base.label.startsWith(base.commit.slice(0, 7) + " ")

/** Inside a sentence: "HEAD", "the branch point of main", "a1b2c3d Fix paging", "the snapshot before", "the start of the session", "the graph file old.json". */
export function baseShort(base: BaseInfo, m: Messages): string {
  const c = m.changes
  switch (base.kind) {
    case "git": return base.label === "HEAD" || isCommitLabel(base) ? base.label : c.theBranch(base.label)
    case "snapshot": return c.snapshot(base.name)
    case "session": return c.session
    case "file": return c.graphFile(base.path)
  }
}

/** The first line of a report: 'Since HEAD (a1b2c3d "Add paging"), uncommitted changes'. */
export function baseLong(base: BaseInfo, m: Messages): string {
  const c = m.changes
  const short = baseShort(base, m)
  switch (base.kind) {
    case "git": {
      const description = `${base.commit.slice(0, 7)} "${base.subject}"`
      const suffix = base.why === "uncommitted" ? c.uncommitted : base.why === "last-commit" ? c.lastCommit : ""
      return c.since(isCommitLabel(base) ? description : `${short} (${description})`) + suffix
    }
    case "snapshot": return c.since(`${short} (${c.saved(shortTime(base.savedAt))})`)
    case "session": return c.since(`${short} (${shortTime(base.startedAt)})`)
    case "file": return c.since(short)
  }
}

/** In a list of earlier states: "HEAD (a1b2c3d)", "branch point of main (a1b2c3d)", "a1b2c3d Fix paging", "snapshot before (2026-12-21 14:30)", "start of the session (2026-12-21 14:30)". */
export function basePick(base: BaseInfo, m: Messages): string {
  switch (base.kind) {
    case "git": return isCommitLabel(base) ? base.label : `${base.label} (${base.commit.slice(0, 7)})`
    case "snapshot": return `${m.changes.snapshotPick(base.name)} (${shortTime(base.savedAt)})`
    case "session": return `${m.changes.sessionPick} (${shortTime(base.startedAt)})`
    case "file": return base.path
  }
}

/** The name a list shows for a node: its name, or "top-level code of src/x.ts" for a module node. */
export function nodeTitle(node: Pick<GraphNode, "kind" | "name" | "file" | "declaredName">, m: Messages): string {
  return node.kind === "module" ? m.changes.module(node.file) : displayName(node)
}

/** "Import cycle", "Layer rule broken", "Import of a missing file", "New file, nothing imports it"; for no-callers: "No callers found" (sure), else by reason. */
export function findingLabel(finding: Finding, m: Messages): string {
  if (finding.kind !== "no-callers") return m.changes.finding[finding.kind]
  return m.changes.noCallers[finding.certainty === "sure" ? "local" : finding.reason]
}

/** The shortest ring of a cycle through its first file, found by a breadth-first walk over `links`: ["a.js", "b.js", "a.js"]. */
export function cycleRing(finding: Extract<Finding, { kind: "cycle" }>): string[] {
  const start = finding.files[0]
  const outgoing = new Map<string, string[]>()
  for (const { from, to } of finding.links) {
    const list = outgoing.get(from)
    if (list) list.push(to)
    else outgoing.set(from, [to])
  }
  const queue = [start]
  const parent = new Map<string, string>([[start, start]])
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]
    for (const to of outgoing.get(file) ?? []) {
      if (to === start) {
        const path = [start]
        for (let step = file; step !== start; step = parent.get(step)!) path.push(step)
        return [start, ...path.reverse()]
      }
      if (parent.has(to)) continue
      parent.set(to, file)
      queue.push(to)
    }
  }
  return []
}

/** "src/ui/list.ts:4 imports src/db/users.ts", "… imports the package pg"; without an import line, the first link: "src/ui/via.ts:2 calls src/db/users.ts". */
export function layerDetail(finding: Extract<Finding, { kind: "layer" }>, m: Messages): string {
  const { from, to, lines, edges } = finding
  if (!lines.length) {
    const edge = edges[0]
    const file = edge.from.startsWith(from + "#") ? from : edge.from.split("#", 1)[0]
    return m.changes.calls(`${file}:${edge.line}`, to!)
  }
  const place = `${from}:${lines[0]}`
  return finding.package ? m.changes.importsPackage(place, finding.package) : m.changes.imports(place, to!)
}

/** Where a moved node was: its earlier file (the earlier id up to its first "#"), or the whole earlier id when it stayed in `currentFile`. */
export function earlierPlace(change: NodeChange, currentFile: string): string {
  const before = change.before ?? change.id
  const file = before.slice(0, before.indexOf("#"))
  return file === currentFile ? before : file
}
