export const SCHEMA_VERSION = 1

export interface Graph {
  schemaVersion: 1
  tool: { name: string; version: string; typescript: string }
  generatedAt: string            // ISO 8601
  root: string                   // absolute path of the root at indexing time; not part of identifiers
  files: FileInfo[]
  nodes: GraphNode[]
  edges: GraphEdge[]
  entryPoints: EntryPoint[]
  unresolved: UnresolvedCalls[]  // calls that could lead to project functions but produced no link
  stats: IndexStats
}

export interface FileInfo {
  path: string                   // path from the root, separator "/"
  lang: "js" | "jsx" | "ts" | "tsx"
  lines: number
  hash: string                   // sha1 of the content
  isTest: boolean
}

export type NodeKind = "function" | "method" | "class" | "module"

export interface GraphNode {
  id: string                     // "<file>#<name>", for example "base/packet.cjs#loadArticle"
  kind: NodeKind
  name: string                   // "loadArticle", "UserService.create", "<module>"
  file: string                   // FileInfo.path
  startLine: number              // 1-based, inclusive
  endLine: number
  parent?: string                // id of the enclosing node: the class for a method, the outer function for a nested one
  exported: boolean
  signature: string              // one line: "loadArticle(code, num)"
  doc?: string                   // first sentence of the JSDoc or comment above the declaration
  hash: string                   // sha1 of the node's text without the text of nested nodes
  externalCalls: ExternalCall[]  // calls of packages, Node built-in modules and global functions
  dynamicCalls: number           // calls whose target cannot be determined statically
}

export interface ExternalCall {
  module: string                 // "node:fs", "express", "<global>"
  name: string                   // "readFileSync", "fetch"
  count: number
}

export type EdgeKind = "call" | "ref" | "import"

export interface GraphEdge {
  from: string                   // node id
  to: string                     // node id
  kind: EdgeKind
  certainty: "sure" | "unsure"
  reason?: "name-match" | "dispatch"   // only when unsure
  lines: number[]                // lines in the file of node `from` where the link occurs
}

export interface EntryPoint {
  id: string                     // "route:GET /api/users", "script:bin/ask.cjs", "export:src/index.ts#parse"
  kind: "route" | "script" | "export" | "custom"
  label: string                  // how to display: "GET /api/users", "bin/ask.cjs"
  nodes: string[]                // ids of the nodes where execution starts
  detector: string               // name of the detector
  file: string
  line: number
  meta?: Record<string, string>  // for example { method: "GET", path: "/api/users" }
}

export interface UnresolvedCalls {
  name: string                   // method name, for example "find"
  reason: "builtin-name" | "too-many-candidates"
  candidates: string[]           // ids of project member functions with this name
  sites: { from: string; line: number }[]   // from: id of the node that contains the call
}

export interface IndexStats {
  files: number
  skippedFiles: number           // not parsed: .vue, .svelte, too large, read error
  nodes: number
  edges: { sure: number; unsure: number }
  entryPoints: Record<string, number>   // by kind
  dynamicCalls: number
  unresolvedMemberCalls: number  // all method calls on untyped values that produced no link
  unlinkedReferences: number     // the target is found in the project but is not a node
  unresolvedImports: { file: string; specifier: string }[]   // imports of project files that are not found
  durationMs: number
}

export interface BlastOptions {
  includeUnsure?: boolean        // true by default
}

export interface BlastNode {
  id: string
  distance: number               // minimum number of links to the nearest target
  viaUnsure: boolean             // true if it cannot be reached by sure links alone
}

export interface BlastRadius {
  targets: string[]
  upstream: BlastNode[]          // who calls the targets, directly or through a chain
  downstream: BlastNode[]        // whom the targets call, directly or through a chain
  entryPoints: { id: string; viaUnsure: boolean }[]
  edges: GraphEdge[]             // all links between the nodes of the beam
  summary: {
    entryPoints: number          // N in "Affected"
    functions: number            // M in "Affected"
    tests: number                // upstream nodes from test files
    uses: number                 // downstream nodes
    unsureEntryPoints: number    // how many of N are reachable only through unsure links
    unsureFunctions: number      // how many of M are reachable only through unsure links
    notCounted: number           // places from Graph.unresolved that could lead to the targets or to upstream
  }
}

export interface BlastReport {
  blast: BlastRadius
  nodes: GraphNode[]             // all nodes of the beam and the targets
  entryPoints: EntryPoint[]
  unresolved: UnresolvedCalls[]  // entries that went into notCounted
}

export interface SearchHit {
  type: "node" | "file" | "entry"
  id: string
  label: string
  file: string
  line?: number
}

export interface FileView {
  files: { path: string; functions: number; entryPoints: number; isTest: boolean }[]
  links: { from: string; to: string; count: number; unsureOnly: boolean }[]   // from and to: FileInfo.path
}

export interface NodeSource {
  id: string
  file: string
  startLine: number
  endLine: number
  code: string
  stale: boolean                 // the file on disk changed after indexing
}
