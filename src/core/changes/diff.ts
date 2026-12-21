import { byCode } from "../graph/index.js"
import {
  EMPTY_HASH, type ChangeReport, type EntryPoint, type FileChange, type Graph, type GraphEdge,
  type GraphNode, type NodeChange, type RemovedEdge,
} from "../model.js"
import { baseName, pairNodes, type NodePairing } from "./pair.js"

export interface GraphDiff {
  pairing: NodePairing
  nodes: NodeChange[]
  files: FileChange[]
  edges: ChangeReport["edges"]
  entryPoints: ChangeReport["entryPoints"]
}

/** The file status explains these gaps. Keep them out of pairing and of every comparison that uses node ids. */
function withoutGaps(graph: Graph, paths: Set<string>): Graph {
  if (!paths.size) return graph
  const nodes = graph.nodes.filter(n => !paths.has(n.file))
  const ids = new Set(nodes.map(n => n.id))
  return {
    ...graph, nodes,
    files: graph.files.filter(f => !paths.has(f.path)),
    edges: graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)),
    // A route can be registered in an intact file while its handler is in a partial one.
    entryPoints: graph.entryPoints.filter(e => !paths.has(e.file))
      .map(e => ({ ...e, nodes: e.nodes.filter(id => ids.has(id)) })).filter(e => e.nodes.length > 0),
  }
}

function edgeChanges(before: Graph, after: Graph, pairing: NodePairing): GraphDiff["edges"] {
  // Index the ends separately. Only a handful of edge kinds can share a pair of ends.
  const current = new Map<string, Map<string, GraphEdge[]>>()
  const added = new Set(after.edges)
  for (const edge of after.edges) {
    let targets = current.get(edge.from)
    if (!targets) current.set(edge.from, (targets = new Map()))
    const list = targets.get(edge.to)
    if (list) list.push(edge)
    else targets.set(edge.to, [edge])
  }
  const removed: RemovedEdge[] = []
  for (const edge of before.edges) {
    const from = pairing.after(edge.from)?.after
    const to = pairing.after(edge.to)?.after
    // A surviving namesake can reuse the id of a removed node. A gone end cannot match that node.
    if (from && to) {
      const match = current.get(from)?.get(to)?.find(e => e.kind === edge.kind && e.certainty === edge.certainty)
      if (match) {
        added.delete(match)
        continue
      }
    }
    const translated: RemovedEdge = { ...edge, from: from ?? edge.from, to: to ?? edge.to }
    if (!from) translated.fromGone = true
    if (!to) translated.toGone = true
    removed.push(translated)
  }
  return { added: [...added], removed }
}

const emptyModule = (n: GraphNode) => n.kind === "module" && n.hash === EMPTY_HASH

function description({ kind, name, file, startLine, endLine, signature, doc }: GraphNode): NodeChange["node"] {
  return { kind, name, file, startLine, endLine, signature, ...(doc !== undefined && { doc }) }
}

function nodeChanges(before: Graph, after: Graph, pairing: NodePairing, edges: GraphDiff["edges"]): NodeChange[] {
  const earlier = new Map(before.nodes.map(n => [n.id, n]))
  const rewired = new Set<string>()
  const track = (edge: GraphEdge) => {
    if (edge.certainty === "sure" && (edge.kind === "call" || edge.kind === "ref")) rewired.add(edge.from)
  }
  for (const edge of edges.added) track(edge)
  for (const edge of edges.removed) if (!edge.fromGone) track(edge)

  const result: NodeChange[] = []
  for (const node of after.nodes) {
    const id = node.id
    const pair = pairing.before(id)
    if (!pair) {
      if (!emptyModule(node)) result.push({ status: "added", id })
      continue
    }
    const old = earlier.get(pair.before)!
    const ids = old.id === id ? { id } : { id, before: old.id }
    if (pair.changed) result.push({ status: "changed", ...ids, node: description(old) })
    else if (emptyModule(node)) continue
    else if (rewired.has(id)) result.push({ status: "rewired", ...ids })
    else if (old.id !== id && (old.file !== node.file || baseName(old.name) !== baseName(node.name))) {
      result.push({ status: "moved", ...ids })
    }
  }
  for (const id of pairing.removed) {
    const node = earlier.get(id)!
    if (!emptyModule(node)) result.push({ status: "removed", id, node: description(node) })
  }
  return result
}

function entryChanges(before: Graph, after: Graph, pairing: NodePairing): GraphDiff["entryPoints"] {
  const same = new Set<EntryPoint>()
  const used = new Set<EntryPoint>()
  const group = (e: EntryPoint) => JSON.stringify([e.kind, e.label])
  const key = (e: EntryPoint, nodes: string[]) => JSON.stringify([e.kind, e.label, [...new Set(nodes)].sort(byCode)])
  // Fill in reverse so pop() always pairs the first remaining entry, even for repeated labels.
  function buckets(entries: EntryPoint[], id: (e: EntryPoint) => string) {
    const map = new Map<string, EntryPoint[]>()
    for (let i = entries.length - 1; i >= 0; i--) {
      const k = id(entries[i])
      const list = map.get(k)
      if (list) list.push(entries[i])
      else map.set(k, [entries[i]])
    }
    return map
  }
  const exact = buckets(after.entryPoints, e => key(e, e.nodes))
  for (const old of before.entryPoints) {
    const nodes = old.nodes.flatMap(id => pairing.after(id)?.after ?? [])
    if (nodes.length !== old.nodes.length) continue
    const match = exact.get(key(old, nodes))?.pop()
    if (match) {
      used.add(old)
      same.add(match)
    }
  }
  const rest = buckets(before.entryPoints.filter(e => !used.has(e)), group)
  const added: string[] = [], changed: string[] = []
  for (const entry of after.entryPoints) {
    if (same.has(entry)) continue
    const old = rest.get(group(entry))?.pop()
    if (old) {
      used.add(old)
      changed.push(entry.id)
    } else added.push(entry.id)
  }
  return { added, changed, removed: before.entryPoints.filter(e => !used.has(e)) }
}

function importsByFile(graph: Graph, moved?: Map<string, string>) {
  const map = new Map<string, Set<string>>()
  const add = (file: string, name: string) => {
    let list = map.get(file)
    if (!list) map.set(file, (list = new Set()))
    list.add(name)
  }
  for (const link of graph.imports) add(link.from, moved?.get(link.to) ?? link.to)
  for (const link of graph.packageImports) add(link.file, link.package)
  return map
}

function fileChanges(before: Graph, after: Graph, pairing: NodePairing, gaps: FileChange[]): FileChange[] {
  const result = [...gaps]
  const oldPaths = new Map([...pairing.files].map(([a, b]) => [b, a]))
  const oldHashes = new Map(before.files.map(f => [f.path, f.hash]))
  const earlier = importsByFile(before, pairing.files)
  const current = importsByFile(after)
  const difference = (a?: Set<string>, b?: Set<string>) => [...a ?? []].filter(n => !b?.has(n)).sort(byCode)
  for (const { path, hash } of after.files) {
    const old = oldPaths.get(path)
    if (old === undefined) result.push({ status: "added", path })
    else if (old !== path) result.push({ status: "moved", path, before: old })
    else if (oldHashes.get(path) !== hash) {
      const a = earlier.get(old), b = current.get(path)
      const added = difference(b, a), removed = difference(a, b)
      const change: FileChange = { status: "changed", path }
      if (added.length || removed.length) change.imports = { added, removed }
      result.push(change)
    }
  }
  for (const { path } of before.files) if (!pairing.files.has(path)) result.push({ status: "removed", path })
  return result.sort((a, b) => byCode(a.path, b.path))
}

export function diffGraphs(before: Graph, after: Graph): GraphDiff {
  const gaps: FileChange[] = []
  const collect = (read: Graph, skipped: Graph, status: "read" | "unread") => {
    const paths = new Set(read.files.map(f => f.path))
    for (const { path, reason } of skipped.skipped) if (paths.has(path)) gaps.push({ status, path, reason })
  }
  collect(before, after, "unread")
  collect(after, before, "read")
  const excluded = new Set(gaps.map(f => f.path))
  // Recovery after a parse error may drop entire declarations or links. Compare the file, never that partial tree.
  const current = new Set(after.stats.syntaxErrors?.map(e => e.file))
  const earlier = new Set(before.stats.syntaxErrors?.map(e => e.file))
  if (current.size || earlier.size) {
    const oldHashes = new Map(before.files.map(f => [f.path, f.hash]))
    const newHashes = new Map(after.files.map(f => [f.path, f.hash]))
    for (const path of new Set([...current, ...earlier])) {
      if (excluded.has(path)) continue
      excluded.add(path)
      if (oldHashes.get(path) === newHashes.get(path)) continue
      if (!newHashes.has(path)) gaps.push({ status: "removed", path })
      else if (!oldHashes.has(path)) gaps.push({ status: "added", path })
      else if (current.has(path) && earlier.has(path)) gaps.push({ status: "changed", path })
      else gaps.push({ status: current.has(path) ? "unread" : "read", path, reason: "syntax" })
    }
  }
  const a = withoutGaps(before, excluded)
  const b = withoutGaps(after, excluded)
  const pairing = pairNodes(a, b)
  const edges = edgeChanges(a, b, pairing)
  return {
    pairing, edges, nodes: nodeChanges(a, b, pairing, edges),
    files: fileChanges(a, b, pairing, gaps), entryPoints: entryChanges(a, b, pairing),
  }
}
