import type { EntryPoint, FileImport, FileInfo, Graph, GraphEdge, GraphNode } from "../model.js"

/** Plain code-unit order for ids and paths; never localeCompare. */
export const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export interface GraphIndex {
  graph: Graph
  nodeById: Map<string, GraphNode>
  fileByPath: Map<string, FileInfo>
  outEdges: Map<string, GraphEdge[]>          // by from
  inEdges: Map<string, GraphEdge[]>           // by to
  nodesByFile: Map<string, GraphNode[]>
  entryPointsByNode: Map<string, EntryPoint[]>
}

/** Keep the declaration searchable and visible without renaming the binding or changing its id. */
export function displayName(node: Pick<GraphNode, "name" | "declaredName">): string {
  return node.declaredName ? `${node.declaredName} (${node.name})` : node.name
}

/** Import sites for selected module nodes. These include type-only and unused bindings, outside the radius. */
export function directImporters(index: GraphIndex, targets: readonly string[]): FileImport[] {
  const paths = new Set<string>()
  for (const id of targets) {
    const node = index.nodeById.get(id)
    if (node?.kind === "module") paths.add(node.file)
  }
  return paths.size ? index.graph.imports.filter(link => link.from !== link.to && paths.has(link.to)) : []
}

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

export function buildIndex(graph: Graph): GraphIndex {
  const nodeById = new Map<string, GraphNode>()
  const nodesByFile = new Map<string, GraphNode[]>()
  for (const node of graph.nodes) {
    nodeById.set(node.id, node)
    push(nodesByFile, node.file, node)
  }
  const fileByPath = new Map<string, FileInfo>()
  for (const file of graph.files) fileByPath.set(file.path, file)
  const outEdges = new Map<string, GraphEdge[]>()
  const inEdges = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) {
    push(outEdges, edge.from, edge)
    push(inEdges, edge.to, edge)
  }
  const entryPointsByNode = new Map<string, EntryPoint[]>()
  for (const entry of graph.entryPoints) for (const id of entry.nodes) push(entryPointsByNode, id, entry)
  return { graph, nodeById, fileByPath, outEdges, inEdges, nodesByFile, entryPointsByNode }
}
