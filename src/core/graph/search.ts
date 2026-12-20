import type { SearchHit } from "../model.js"
import { byCode, type GraphIndex } from "./index.js"

export type QueryResolution =
  | { status: "found"; targets: string[] }
  | { status: "ambiguous"; candidates: SearchHit[] }
  | { status: "not-found" }

/** Last part of a name after the dot; the whole name when there is no dot. */
const lastPart = (name: string) => name.slice(name.lastIndexOf(".") + 1)

function isSubsequence(needle: string, text: string): boolean {
  let at = 0
  for (const ch of text) if (ch === needle[at] && ++at === needle.length) return true
  return needle.length === 0
}

/** 0 exact, 1 prefix, 2 substring, 3 subsequence, undefined when nothing matches. Both sides are lower case. */
function rankOf(needle: string, text: string): number | undefined {
  if (text === needle) return 0
  if (text.startsWith(needle)) return 1
  if (text.includes(needle)) return 2
  if (isSubsequence(needle, text)) return 3
  return undefined
}

function bestRank(needle: string, texts: string[]): number | undefined {
  let best: number | undefined
  for (const text of texts) {
    const rank = rankOf(needle, text.toLowerCase())
    if (rank !== undefined && (best === undefined || rank < best)) best = rank
  }
  return best
}

const nodeHit = (n: GraphIndex["graph"]["nodes"][number]): SearchHit =>
  ({ type: "node", id: n.id, label: n.name, file: n.file, line: n.startLine })
const entryHit = (e: GraphIndex["graph"]["entryPoints"][number]): SearchHit =>
  ({ type: "entry", id: e.id, label: e.label, file: e.file, line: e.line })

export function search(index: GraphIndex, query: string, limit = 20): SearchHit[] {
  const needle = query.toLowerCase()
  if (needle === "") return []
  const found: { rank: number; hit: SearchHit }[] = []
  const add = (rank: number | undefined, hit: SearchHit) => { if (rank !== undefined) found.push({ rank, hit }) }

  for (const node of index.graph.nodes) {
    if (node.kind === "module") continue
    add(bestRank(needle, [node.name, lastPart(node.name)]), nodeHit(node))
  }
  for (const file of index.graph.files) {
    add(bestRank(needle, [file.path, file.path.slice(file.path.lastIndexOf("/") + 1)]),
      { type: "file", id: file.path, label: file.path, file: file.path })
  }
  for (const entry of index.graph.entryPoints) {
    add(bestRank(needle, [entry.label]), entryHit(entry))
  }

  found.sort((a, b) =>
    a.rank - b.rank || a.hit.label.length - b.hit.label.length || byCode(a.hit.label, b.hit.label) ||
    byCode(a.hit.type, b.hit.type) || byCode(a.hit.id, b.hit.id))
  return found.slice(0, limit).map((f) => f.hit)
}

/** `a` holds every element of `b`. */
const covers = (a: Set<string>, b: Set<string>) => [...b].every((id) => a.has(id))

/**
 * A node id or an entry point id is found as it is. Otherwise a query is matched against function names and entry
 * point labels; matches that stand for the same nodes as an earlier one, or for part of the nodes of another one,
 * are dropped, so that the export of a class does not compete with the class. More than one left is ambiguous.
 */
export function resolveQuery(index: GraphIndex, query: string): QueryResolution {
  if (index.nodeById.has(query)) return { status: "found", targets: [query] }

  const entry = index.graph.entryPoints.find((e) => e.id === query)
  if (entry) return { status: "found", targets: [...entry.nodes] }

  const byId = <T extends { id: string }>(a: T, b: T) => byCode(a.id, b.id)
  const matches = [
    ...index.graph.nodes
      .filter((n) => n.kind !== "module" && (n.name === query || lastPart(n.name) === query))
      .sort(byId)
      .map((n) => ({ hit: nodeHit(n), targets: [n.id] })),
    ...index.graph.entryPoints
      .filter((e) => e.label === query)
      .sort(byId)
      .map((e) => ({ hit: entryHit(e), targets: [...e.nodes] })),
  ].map((m) => ({ ...m, set: new Set(m.targets) }))
  const left = matches.filter((m, i) => matches.every((other, j) => {
    if (j === i) return true
    const same = covers(m.set, other.set) && covers(other.set, m.set)
    return same ? j > i : !covers(other.set, m.set)
  }))

  if (left.length === 0) return { status: "not-found" }
  if (left.length === 1) return { status: "found", targets: left[0].targets }
  return { status: "ambiguous", candidates: left.map((m) => m.hit) }
}
