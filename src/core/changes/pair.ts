import { EMPTY_HASH, type Graph, type GraphNode } from "../model.js"

export type PairHow = "file" | "id" | "hash" | "signature" | "single" | "order" | "moved"

export interface NodePair {
  before: string            // id in the earlier graph
  after: string             // id in the current graph
  how: PairHow
  changed: boolean          // the two hashes differ
  ambiguous?: true          // paired by order alone inside a group of same-named nodes
}

export interface NodePairing {
  pairs: NodePair[]         // in the order of after.nodes
  added: string[]           // ids of `after` without a pair, in the order of after.nodes
  removed: string[]         // ids of `before` without a pair, in the order of before.nodes
  files: Map<string, string>   // earlier path -> current path, for every file both graphs have (same path, or moved whole)
  after(beforeId: string): NodePair | undefined
  before(afterId: string): NodePair | undefined
}

/** The name without the "~N" tails the indexer gives to repeated names, in every part of a nested name: "C.read~2.inner" -> "C.read.inner". */
export function baseName(name: string): string {
  if (!name.includes("~")) return name
  // a nested node is named after its parent's unique name, so a parent's tail sits in the middle of the child's name
  return name.split(".").map((part) => part.replace(/~\d+$/, "") || part).join(".")
}

/** The items whose key occurs exactly once in the list, by key. */
function uniqueBy<T>(list: T[], key: (item: T) => string): Map<string, T> {
  const count = new Map<string, number>()
  for (const item of list) count.set(key(item), (count.get(key(item)) ?? 0) + 1)
  const unique = new Map<string, T>()
  for (const item of list) if (count.get(key(item)) === 1) unique.set(key(item), item)
  return unique
}

function nodesByFile(graph: Graph): Map<string, GraphNode[]> {
  const byFile = new Map<string, GraphNode[]>()
  for (const node of graph.nodes) {
    const list = byFile.get(node.file)
    if (list) list.push(node)
    else byFile.set(node.file, [node])
  }
  return byFile
}

function pairFiles(before: Graph, after: Graph): Map<string, string> {
  const files = new Map<string, string>()
  const beforePaths = new Set(before.files.map((f) => f.path))
  const afterPaths = new Set(after.files.map((f) => f.path))
  for (const file of before.files) if (afterPaths.has(file.path)) files.set(file.path, file.path)
  // a file moved whole: its content hash is found once among the paths only the earlier graph has, and once among the current ones
  const gone = uniqueBy(before.files.filter((f) => !afterPaths.has(f.path)), (f) => f.hash)
  const come = uniqueBy(after.files.filter((f) => !beforePaths.has(f.path)), (f) => f.hash)
  for (const [hash, file] of gone) {
    const moved = come.get(hash)
    if (moved) files.set(file.path, moved.path)
  }
  return files
}

export function pairNodes(before: Graph, after: Graph): NodePairing {
  const byBefore = new Map<string, NodePair>()
  const byAfter = new Map<string, NodePair>()
  const pair = (b: GraphNode, a: GraphNode, how: PairHow, ambiguous = false) => {
    const found: NodePair = { before: b.id, after: a.id, how, changed: b.hash !== a.hash, ...(ambiguous ? { ambiguous: true as const } : {}) }
    byBefore.set(b.id, found)
    byAfter.set(a.id, found)
  }

  /** Same-named nodes of one path; each pass sees only what the passes before it left. */
  const pairGroup = (earlier: GraphNode[], current: GraphNode[]) => {
    if (earlier.length === 1 && current.length === 1) {
      pair(earlier[0], current[0], earlier[0].id === current[0].id ? "id" : "single")
      return
    }
    const byHash = new Map<string, { nodes: GraphNode[]; next: number }>()
    for (const node of earlier) {
      const queue = byHash.get(node.hash)
      if (queue) queue.nodes.push(node)
      else byHash.set(node.hash, { nodes: [node], next: 0 })
    }
    for (const node of current) {
      const queue = byHash.get(node.hash)
      if (queue && queue.next < queue.nodes.length) pair(queue.nodes[queue.next++], node, "hash")
    }

    let restB = earlier.filter((n) => !byBefore.has(n.id))
    let restA = current.filter((n) => !byAfter.has(n.id))
    const bySignature = uniqueBy(restB, (n) => n.signature)
    for (const [signature, node] of uniqueBy(restA, (n) => n.signature)) {
      const match = bySignature.get(signature)
      if (match) pair(match, node, "signature")
    }

    restB = restB.filter((n) => !byBefore.has(n.id))
    restA = restA.filter((n) => !byAfter.has(n.id))
    if (restB.length === 1 && restA.length === 1) pair(restB[0], restA[0], "single")
    else for (let i = 0; i < Math.min(restB.length, restA.length); i++) pair(restB[i], restA[i], "order", true)
  }

  const pairSamePath = (earlier: GraphNode[], current: GraphNode[]) => {
    const moduleB = earlier.find((n) => n.kind === "module")
    const moduleA = current.find((n) => n.kind === "module")
    if (moduleB && moduleA) pair(moduleB, moduleA, "id")
    type Group = { earlier: GraphNode[]; current: GraphNode[] }
    const groups = new Map<string, Group>()
    const groupOf = (node: GraphNode) => {
      const name = baseName(node.name)
      let group = groups.get(name)
      if (!group) groups.set(name, (group = { earlier: [], current: [] }))
      return group
    }
    for (const node of earlier) if (node.kind !== "module") groupOf(node).earlier.push(node)
    for (const node of current) if (node.kind !== "module") groupOf(node).current.push(node)
    for (const group of groups.values()) {
      const { earlier, current } = group
      if (earlier.length === 0 || current.length === 0) continue
      if (earlier.length === 1 && current.length === 1) {
        pairGroup(earlier, current)
        continue
      }
      // Parents precede their children in the index. A method's "~2" can change
      // when it trades places with another method containing an identical helper.
      const parents = new Map<string, Group>()
      for (const node of earlier) {
        const owner = node.parent && byBefore.get(node.parent)
        if (!owner || owner.ambiguous) continue
        let children = parents.get(owner.after)
        if (!children) parents.set(owner.after, (children = { earlier: [], current: [] }))
        children.earlier.push(node)
      }
      for (const node of current) if (node.parent) parents.get(node.parent)?.current.push(node)
      for (const children of parents.values()) {
        if (children.current.length) pairGroup(children.earlier, children.current)
      }
      const left = earlier.filter(n => !byBefore.has(n.id))
      if (left.length) pairGroup(left, current.filter(n => !byAfter.has(n.id)))
    }
  }

  const pairByName = (earlier: GraphNode[], current: GraphNode[]) => {
    const byName = new Map(current.map((n) => [n.name, n]))
    for (const node of earlier) {
      const match = byName.get(node.name)
      if (match) pair(node, match, "file")
    }
  }

  const files = pairFiles(before, after)
  const beforeByFile = nodesByFile(before)
  const afterByFile = nodesByFile(after)
  for (const [from, to] of files) {
    const earlier = beforeByFile.get(from) ?? []
    const current = afterByFile.get(to) ?? []
    if (from === to) pairSamePath(earlier, current)
    else pairByName(earlier, current)
  }

  // top-level code with no text of its own has the same hash in every file, so its hash says nothing
  const movable = (node: GraphNode, paired: Map<string, NodePair>) =>
    !paired.has(node.id) && !(node.kind === "module" && node.hash === EMPTY_HASH)
  const kindAndHash = (node: GraphNode) => `${node.kind} ${node.hash}`
  const gone = uniqueBy(before.nodes.filter((n) => movable(n, byBefore)), kindAndHash)
  for (const [key, node] of uniqueBy(after.nodes.filter((n) => movable(n, byAfter)), kindAndHash)) {
    const match = gone.get(key)
    if (match) pair(match, node, "moved")
  }

  return {
    pairs: after.nodes.flatMap((n) => byAfter.get(n.id) ?? []),
    added: after.nodes.filter((n) => !byAfter.has(n.id)).map((n) => n.id),
    removed: before.nodes.filter((n) => !byBefore.has(n.id)).map((n) => n.id),
    files,
    after: (beforeId) => byBefore.get(beforeId),
    before: (afterId) => byAfter.get(afterId),
  }
}
