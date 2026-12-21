export const SCHEMA_VERSION = 4

export interface ActivityEntry {
  id: string
  at: string
  tool: string
  args: Record<string, string | number | boolean | string[]>
  targets: string[]
  v: string
  ids: string[]
  idsTotal: number
  files: number
  bytes: number
  sourceBytes: number
  ms: number
  error?: true
}

export interface ActivityPage { entries: ActivityEntry[]; v: string; generatedAt: string; reset: boolean; firstId?: string }

export type BaseInfo =
  | { kind: "git"; commit: string; label: string; subject: string; why?: "uncommitted" | "branch-point" | "last-commit" }
      // label: "HEAD", "branch point of main", "a1b2c3d Fix paging"; why: set when the rules picked this commit by default
  | { kind: "snapshot"; id: string; name: string; savedAt: string }
  | { kind: "session"; startedAt: string }
  | { kind: "file"; path: string }

export interface BaseOption { id: string; info: BaseInfo }
export interface Bases { options: BaseOption[]; default: string | null }     // default: an id among the options, or null: nothing to compare with
export interface BasesAnswer extends Bases { auto: boolean }      // auto: the screen compares by itself after the first picture

/** sha1 of the empty string: the hash of a node with no text of its own. */
export const EMPTY_HASH = "da39a3ee5e6b4b0d3255bfef95601890afd80709"

export interface Graph {
  schemaVersion: typeof SCHEMA_VERSION
  tool: { name: string; version: string; typescript: string }
  generatedAt: string            // ISO 8601
  root: string                   // absolute path of the root at indexing time; not part of identifiers
  files: FileInfo[]
  nodes: GraphNode[]
  edges: GraphEdge[]
  entryPoints: EntryPoint[]
  unresolved: UnresolvedCalls[]  // calls that could lead to project functions but produced no link
  stats: IndexStats
  analysis: { ignore: string[]; detectors: string[] }   // given from outside: the --ignore masks and the names of the detectors that ran
  settings: { effects: EffectRule[]; trailIgnore: string[] } // project settings, with masks expanded to file paths
  skipped: SkippedFile[]         // files the scan found and did not read, by path; stats.skippedFiles is their number
  imports: FileImport[]          // project imports, including a file importing itself, ordered by from, line, to
  packageImports: PackageImport[]   // every import of a package or a built-in module, ordered by file, line, package
}

export interface FileImport {
  from: string                   // FileInfo.path of the importing file
  to: string                     // FileInfo.path of the imported file
  line: number                   // the line of the statement or call
  // gone after the build: `import type`, `export type … from`, and, unless verbatimModuleSyntax is on,
  // a declaration whose every name is marked `type`
  typeOnly?: true
  lazy?: true                    // every site is a require(…) or import(…) inside a function represented by a graph node
}

export interface PackageImport {
  file: string                   // FileInfo.path
  package: string                // "pg", "@prisma/client", "node:fs"
  line: number
  typeOnly?: true
}

export interface FileInfo {
  path: string                   // path from the root, separator "/"
  lang: "js" | "jsx" | "ts" | "tsx"
  lines: number
  bytes: number                  // bytes on disk before decoding or normalizing line endings
  hash: string                   // sha1 of the content with CRLF treated as LF in text files
  isTest: boolean
  script?: true                  // the file has no import and no export, ES or CommonJS
}

export interface SkippedFile {
  path: string                   // path from the root, separator "/"
  reason: "unsupported" | "minified" | "too-large" | "unreadable"
}

export type NodeKind = "function" | "method" | "class" | "module"

export interface GraphNode {
  id: string                     // "<file>#<name>", for example "base/packet.cjs#loadArticle"
  kind: NodeKind
  name: string                   // "loadArticle", "UserService.create", "<module>"
  declaredName?: string          // explicit function expression name when the binding gives it a different name
  file: string                   // FileInfo.path
  startLine: number              // 1-based, inclusive
  endLine: number
  parent?: string                // id of the enclosing node: the class for a method, the outer function for a nested one
  exported: boolean
  signature: string              // one line: "loadArticle(code, num)"
  doc?: string                   // first sentence of the JSDoc or comment above the declaration
  hash: string                   // sha1 of the node's own text: without nested nodes and the comments above them, for a module also without import and export lines; blank lines, the spacing of an empty pair of brackets and a trailing comma do not count
  externalCalls: ExternalCall[]  // calls of packages, Node built-in modules and global functions
  dynamicCalls: number           // calls whose target cannot be determined statically
  member?: true                  // a function written as a property of an object: called through the object
}

export interface ExternalCall {
  module: string                 // "node:fs", "express", "<global>"
  name: string                   // "readFileSync", "fetch"
  count: number
  lines: number[]                // first 20 source locations
}

export type EdgeKind = "call" | "ref" | "import" | "read"  // read: a value defined at the top level of another file
export type Certainty = "sure" | "unsure"

export interface GraphEdge {
  from: string                   // node id
  to: string                     // node id
  kind: EdgeKind
  certainty: Certainty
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

export interface SyntaxIssue {
  file: string
  line: number
  column: number
  code: number
  message: string
}

/** One line per occurrence, grouped by file so large projects do not repeat a path for each missed call. */
export interface CallSites { file: string; dynamic?: number[]; unresolved?: number[]; unlinked?: number[] }

export interface IndexStats {
  syntaxErrors?: SyntaxIssue[]
  unmatchedIgnore?: string[]
  profileFolders?: string[]
  callSites?: CallSites[]
  files: number
  skippedFiles: number           // not parsed: unsupported (.astro, .vue, .svelte), minified, too large, unreadable (Graph.skipped)
  nodes: number
  edges: { sure: number; unsure: number }
  entryPoints: Record<string, number>   // by kind
  dynamicCalls: number
  unresolvedMemberCalls: number  // all method calls on untyped values that produced no link
  unlinkedReferences: number     // the target is found in the project but is not a node
  unresolvedImports: { file: string; specifier: string; line?: number }[]   // first occurrence of each missing project import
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
  warnings?: string[]
  importers?: FileImport[]       // direct import sites of selected modules, including type-only bindings
  blast: BlastRadius
  nodes: GraphNode[]             // all nodes of the beam and the targets
  entryPoints: EntryPoint[]
  unresolved: UnresolvedCalls[]  // entries that went into notCounted
}

export const EFFECT_KINDS = ["database", "network", "files", "process", "response", "storage", "output"] as const
export type EffectKind = typeof EFFECT_KINDS[number]
export interface EffectRule { kind: EffectKind; packages: string[] }

export interface Effect extends ExternalCall {
  kind: EffectKind
  primary: boolean
  access?: "read" | "write"
}

export interface TrailOptions { includeUnsure?: boolean; includeTests?: boolean; maxDepth?: number; maxSteps?: number }
export interface TrailStart { entryPoint?: string; nodes: string[] }
export interface TrailStep {
  id: string
  depth: number
  parent: number | null          // step numbers are one-based
  via: { kind: EdgeKind; certainty: Certainty; reason?: GraphEdge["reason"]; line: number } | null
  repeat?: number                // may point forward after a shallower visit
  effects: Effect[]
  onSpine: boolean
  cut?: true
}
export interface TrailResult { step: number; effect: Effect; alsoFrom: number[] }
export interface Trail {
  start: TrailStart
  steps: TrailStep[]
  results: TrailResult[]
  truncated: boolean
  counts: { steps: number; onSpine: number; results: number; unsureSteps: number }
}
export interface PathOptions { includeUnsure?: boolean; includeTests?: boolean; maxVisited?: number }
export type Path =
  | { found: true; certainty: Certainty; steps: Pick<TrailStep, "id" | "via">[] }
  | { found: false; truncated: boolean }
export interface TrailReport { trail: Trail; nodes: GraphNode[]; entryPoint?: EntryPoint; note: string; warnings?: string[] }
export interface PathReport { path: Path; nodes: GraphNode[]; note: string; warnings?: string[] }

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

export interface ChangeReport {
  schemaVersion: typeof SCHEMA_VERSION
  base: BaseInfo | null
  graph: string                              // Graph.generatedAt of the current graph
  nodes: NodeChange[]
  files: FileChange[]
  edges: { added: GraphEdge[]; removed: RemovedEdge[] }
  entryPoints: { added: string[]; changed: string[]; removed: EntryPoint[] }
  affected: BlastRadius["summary"] | null
  findings: Finding[]
  layers: { name: string; files: number }[] | null
  warnings: string[]
}
export interface NodeChange {
  status: "added" | "changed" | "rewired" | "moved" | "removed"
  id: string                                 // in the current graph; for removed, in the earlier one
  before?: string                            // the earlier id, when it is another one
  node?: Pick<GraphNode, "kind" | "name" | "file" | "startLine" | "endLine" | "signature" | "doc">   // the earlier node: for removed and for changed
}
export interface FileChange {
  status: "added" | "changed" | "moved" | "removed" | "unread" | "read"
  path: string
  before?: string
  reason?: SkippedFile["reason"] | "syntax"
  imports?: { added: string[]; removed: string[] }
}
export interface RemovedEdge extends GraphEdge { fromGone?: true; toGone?: true }
export type FindingState = "new" | "old" | "now"
export type Finding =
  | { kind: "cycle"; state: FindingState; files: string[]; links: FileImport[]; newLinks: FileImport[] }
  | { kind: "no-callers"; state: FindingState; node: string; certainty: "sure" | "unsure"; reason: "local" | "exported" | "global" | "name-only" | "only-tests" }
  | { kind: "unimported-file"; state: FindingState; file: string }
  | { kind: "layer"; state: FindingState; fromLayer: string; toLayer: string; from: string; to?: string; package?: string;
      lines: number[]; edges: { from: string; to: string; line: number }[] }
  | { kind: "missing-import"; state: FindingState; file: string; specifier: string }
