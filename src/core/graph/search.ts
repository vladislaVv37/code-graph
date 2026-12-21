import { baseName } from "../changes/pair.js"
import type { GraphNode, SearchHit } from "../model.js"
import { byCode, displayName, type GraphIndex } from "./index.js"

export type QueryResolution =
  | { status: "found"; targets: string[]; entryPoint?: string }
  | { status: "ambiguous"; candidates: SearchHit[] }
  | { status: "not-found" }

/** Last part of a name after the dot; the whole name when there is no dot. */
const lastPart = (name: string) => name.slice(name.lastIndexOf(".") + 1)

function nodeNames(node: GraphNode): string[] {
  const canonical = baseName(node.name)
  const names = [node.name, lastPart(node.name)]
  if (canonical !== node.name) names.push(canonical, lastPart(canonical))
  if (node.declaredName) names.push(node.declaredName)
  return names
}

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
  ({ type: "node", id: n.id, label: displayName(n), file: n.file, line: n.startLine })
const entryHit = (e: GraphIndex["graph"]["entryPoints"][number]): SearchHit =>
  ({ type: "entry", id: e.id, label: e.label, file: e.file, line: e.line })

export function search(index: GraphIndex, query: string, limit = 20): SearchHit[] {
  const needle = query.toLowerCase()
  if (needle === "") return []
  // Paste an id from the CLI, or e.g. "routes/users.ts:42". A bare file name should stay a single file hit.
  const path = needle.replace(/\\/g, "/").replace(/^\.\//, "")
  const place = /^(.*):(\d+)$/.exec(path)
  const atPlace = (file: string, line: number) => place && line === Number(place[2]) &&
    (file.toLowerCase() === place[1] || file.toLowerCase().endsWith("/" + place[1]))
  const found: { rank: number; hit: SearchHit }[] = []
  const add = (rank: number | undefined, hit: SearchHit) => { if (rank !== undefined) found.push({ rank, hit }) }

  for (const node of index.graph.nodes) {
    if (path.includes("#") && node.id.toLowerCase() === path) add(-1, nodeHit(node))
    else if (node.kind !== "module") add(atPlace(node.file, node.startLine) ? 0 : bestRank(needle, nodeNames(node)), nodeHit(node))
  }
  for (const file of index.graph.files) {
    add(bestRank(needle, [file.path, file.path.slice(file.path.lastIndexOf("/") + 1)]),
      { type: "file", id: file.path, label: file.path, file: file.path })
  }
  for (const entry of index.graph.entryPoints) {
    if (entry.id.toLowerCase() === path) add(-1, entryHit(entry))
    else add(atPlace(entry.file, entry.line) ? 0 : bestRank(needle, [entry.label]), entryHit(entry))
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
export function resolveQuery(index: GraphIndex, query: string, options: { keepEntry?: boolean } = {}): QueryResolution {
  if (index.nodeById.has(query)) return { status: "found", targets: [query] }

  const entry = index.graph.entryPoints.find((e) => e.id === query)
  if (entry) return { status: "found", targets: [...entry.nodes], ...(options.keepEntry && { entryPoint: entry.id }) }

  const byId = <T extends { id: string }>(a: T, b: T) => byCode(a.id, b.id)
  const path = query.replace(/\\/g, "/").replace(/^\.\//, "")
  const file = index.nodesByFile.get(path)
  const needle = query.toLowerCase()
  if (!needle.trim()) return { status: "not-found" }

  // Keep exact name and label precedence. A partial query must never silently pick one of several targets.
  const collect = (accept: (name: string) => boolean) => [
    ...index.graph.nodes
      .filter(n => n.kind !== "module" && nodeNames(n).some(accept)).sort(byId)
      .map(n => ({ hit: nodeHit(n), targets: [n.id] })),
    ...index.graph.entryPoints
      .filter(e => accept(e.label)).sort(byId)
      .map(e => ({ hit: entryHit(e), targets: [...e.nodes] })),
  ]
  let matches = collect(name => name === query)
  if (!matches.length && file?.length) return { status: "found", targets: file.map(n => n.id) }
  if (!matches.length && !query.includes("#") && !/^(route|script|custom|export):/.test(query)) {
    matches = collect(name => name.toLowerCase() === needle)
    if (!matches.length) matches = collect(name => name.toLowerCase().includes(needle))
  }
  // Compare only intersecting matches. A short query can hit thousands of unrelated functions.
  const distinct = matches.map(m => ({ ...m, set: new Set(m.targets) }))
  const holders = new Map<string, number[]>()
  distinct.forEach(({ set }, i) => {
    for (const id of set) {
      if (!holders.has(id)) holders.set(id, [])
      holders.get(id)!.push(i)
    }
  })
  const left = distinct.filter((m, i) => (holders.get(m.targets[0]) ?? []).every(j => {
    const other = distinct[j]
    return i === j || other.set.size < m.set.size || (other.set.size === m.set.size && j > i) || !covers(other.set, m.set)
  }))

  if (left.length === 0) return { status: "not-found" }
  if (left.length === 1) {
    const { hit, targets } = left[0]
    // A package export and its implementation can name the same node. A trail keeps the requested label.
    const named = options.keepEntry && (hit.type === "entry" ? hit : matches.find(candidate =>
      candidate.hit.type === "entry" && candidate.hit.label === query && candidate.targets.length === targets.length
      && candidate.targets.every(id => left[0].set.has(id)))?.hit)
    return { status: "found", targets, ...(named && { entryPoint: named.id }) }
  }
  return { status: "ambiguous", candidates: left.map((m) => m.hit) }
}
