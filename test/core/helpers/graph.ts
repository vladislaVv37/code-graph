import type {
  ChangeReport, EdgeKind, EntryPoint, FileImport, FileInfo, Graph, GraphEdge, GraphNode, PackageImport, UnresolvedCalls,
} from "../../../src/core/model.js"

export interface GraphSpec {
  files?: Record<string, { isTest?: boolean; hash?: string }>
  nodes: string[]                                   // id "<file>#<name>"; kind "module" for "<module>", otherwise "function"
  node?: Record<string, Partial<GraphNode>>         // overrides by id, applied last
  edges: [from: string, to: string, kind?: EdgeKind, certainty?: "sure" | "unsure"][]
  entryPoints?: { id: string; kind: EntryPoint["kind"]; nodes: string[] }[]   // label = part of id after the first ":", file = file of the first node
  unresolved?: UnresolvedCalls[]
  imports?: FileImport[]
  packageImports?: PackageImport[]
}

const langOf = (path: string): FileInfo["lang"] =>
  /\.tsx$/.test(path) ? "tsx" : /\.(ts|mts|cts)$/.test(path) ? "ts" : /\.jsx$/.test(path) ? "jsx" : "js"

export function makeGraph(spec: GraphSpec): Graph {
  const nodes: GraphNode[] = []
  const lineCount = new Map<string, number>()
  const nodeLine = new Map<string, number>()
  for (const id of spec.nodes) {
    const cut = id.indexOf("#")
    const file = id.slice(0, cut)
    const name = id.slice(cut + 1)
    const line = (lineCount.get(file) ?? 0) + 1
    lineCount.set(file, line)
    nodeLine.set(id, line)
    nodes.push({
      id, kind: name === "<module>" ? "module" : "function", name, file,
      startLine: line, endLine: line, exported: false, signature: `${name}()`,
      hash: `h-${id}`, externalCalls: [], dynamicCalls: 0,
      ...spec.node?.[id],
    })
  }

  const paths = new Set<string>(lineCount.keys())
  for (const path of Object.keys(spec.files ?? {})) paths.add(path)
  const files: FileInfo[] = [...paths].map((path) => ({
    path, lang: langOf(path), bytes: 100, lines: lineCount.get(path) ?? 1, hash: spec.files?.[path]?.hash ?? `h-${path}`,
    isTest: spec.files?.[path]?.isTest ?? false,
  }))

  const edges: GraphEdge[] = spec.edges.map(([from, to, kind = "call", certainty = "sure"]) => ({
    from, to, kind, certainty, lines: [nodeLine.get(from) ?? 1],
    ...(certainty === "unsure" ? { reason: "name-match" as const } : {}),
  }))

  const entryPoints: EntryPoint[] = (spec.entryPoints ?? []).map((e) => {
    const first = e.nodes[0]
    return {
      id: e.id, kind: e.kind, label: e.id.slice(e.id.indexOf(":") + 1), nodes: e.nodes, detector: "test",
      file: first.slice(0, first.indexOf("#")), line: nodeLine.get(first) ?? 1,
    }
  })
  const entryCounts: Record<string, number> = {}
  for (const e of entryPoints) entryCounts[e.kind] = (entryCounts[e.kind] ?? 0) + 1
  const unsureCount = edges.filter((e) => e.certainty === "unsure").length

  return {
    schemaVersion: 4,
    settings: { effects: [], trailIgnore: [] },
    tool: { name: "codegraph", version: "0.0.0", typescript: "5.9.3" },
    generatedAt: "2026-01-01T00:00:00.000Z",
    root: "/test",
    files, nodes, edges, entryPoints,
    unresolved: spec.unresolved ?? [],
    stats: {
      files: files.length, skippedFiles: 0, nodes: nodes.length,
      edges: { sure: edges.length - unsureCount, unsure: unsureCount },
      entryPoints: entryCounts, dynamicCalls: 0, unresolvedMemberCalls: 0,
      unlinkedReferences: 0, unresolvedImports: [], durationMs: 0,
    },
    analysis: { ignore: [], detectors: [] },
    skipped: [],
    imports: spec.imports ?? [],
    packageImports: spec.packageImports ?? [],
  }
}

/** An empty report on the given graph, with the fields a test needs replaced. */
export function makeReport(graph: Graph, over: Partial<ChangeReport> = {}): ChangeReport {
  return {
    schemaVersion: 4, graph: graph.generatedAt,
    base: { kind: "git", commit: "a".repeat(40), label: "HEAD", subject: "First", why: "uncommitted" },
    nodes: [], files: [], edges: { added: [], removed: [] }, entryPoints: { added: [], changed: [], removed: [] },
    affected: null, findings: [], layers: null, warnings: [], ...over,
  }
}

/** Edges as "from -> to kind certainty[ reason]", in the order of graph.edges. */
export function edgeList(graph: Graph): string[] {
  return graph.edges.map((e) => `${e.from} -> ${e.to} ${e.kind} ${e.certainty}${e.reason ? ` ${e.reason}` : ""}`)
}

export const G1 = makeGraph({
  files: { "t.test.js": { isTest: true } },
  nodes: ["a.js#<module>", "a.js#main", "b.js#load", "b.js#parse", "c.js#util", "c.js#deep",
          "t.test.js#<module>", "d.js#lonely", "d.js#maybe"],
  edges: [
    ["a.js#<module>", "a.js#main"], ["a.js#main", "b.js#load"], ["b.js#load", "b.js#parse"],
    ["b.js#parse", "c.js#util"], ["c.js#util", "c.js#deep"], ["c.js#deep", "c.js#util"],
    ["t.test.js#<module>", "b.js#parse"], ["d.js#lonely", "d.js#maybe"],
    ["d.js#maybe", "b.js#parse", "call", "unsure"],
  ],
  entryPoints: [
    { id: "script:a.js", kind: "script", nodes: ["a.js#<module>"] },
    { id: "script:d.js", kind: "script", nodes: ["d.js#lonely"] },
  ],
  unresolved: [{ name: "parse", reason: "builtin-name", candidates: ["b.js#parse"],
                 sites: [{ from: "c.js#util", line: 3 }, { from: "d.js#lonely", line: 9 }] }],
})
