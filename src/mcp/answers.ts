import { baseName } from "../core/changes/pair.js"
import { baseLong } from "../core/changes/titles.js"
import { blastRadius } from "../core/graph/blast.js"
import type { GraphIndex } from "../core/graph/index.js"
import { pathBetween } from "../core/graph/path.js"
import { search } from "../core/graph/search.js"
import { isTestNode } from "../core/graph/steps.js"
import { trail } from "../core/graph/trail.js"
import type {
  BlastNode, ChangeReport, EntryPoint, ExternalCall, Finding, GraphEdge, GraphNode, NodeSource, SearchHit, TrailStart,
} from "../core/model.js"
import { messages } from "../i18n/index.js"
import { candidate, type Redirect, type Reuse } from "./history.js"
import { DEFAULT_BYTES, page, type Fields, type Lists } from "./page.js"
import { short, ToolProblem } from "./problem.js"
import type { Args, FunctionField } from "./schema.js"

export const hit = (index: GraphIndex, h: SearchHit) => {
  const n = h.type === "node" && index.nodeById.get(h.id)
  if (n) return { type: h.type, ...candidate(n) }
  if (h.type === "file") return { type: h.type, id: h.id }
  return { ...h, label: short(h.label) }
}

/** A file target can expand to thousands of nodes. Inspect each selected file once. */
function namesakes(index: GraphIndex, ids: Iterable<string>) {
  const files = new Map<string, Map<string, GraphNode[]>>()
  for (const id of ids) {
    const node = index.nodeById.get(id)
    if (!node) continue
    if (!files.has(node.file)) files.set(node.file, new Map())
    files.get(node.file)!.set(baseName(node.name), [])
  }
  const result = []
  for (const [file, groups] of files) {
    for (const n of index.nodesByFile.get(file) ?? []) groups.get(baseName(n.name))?.push(n)
    for (const nodes of groups.values()) if (nodes.length > 1) for (const n of nodes) result.push(candidate(n))
  }
  return result
}

const locations = (lines: number[]) => ({ lines: lines.slice(0, 5), sites: lines.length })
const external = (e: ExternalCall) => ({ ...e, name: short(e.name), module: short(e.module), lines: e.lines.slice(0, 5) })
const entry = (e: EntryPoint) => ({ id: e.id, kind: e.kind, label: short(e.label), file: e.file, line: e.line })

export function overview(index: GraphIndex, args: Args<"overview">, header: Fields) {
  const { files, nodes, entryPoints, stats } = index.graph
  const folders = new Map<string, number>()
  for (const { path } of files) {
    const folder = path.includes("/") ? path.slice(0, path.indexOf("/")) : "."
    folders.set(folder, (folders.get(folder) ?? 0) + 1)
  }
  const summary = { files: files.length, nodes: nodes.length,
    functions: nodes.filter(n => n.kind === "method" || n.kind === "function").length,
    entryPoints: entryPoints.length, byKind: stats.entryPoints, links: stats.edges, folders: folders.size }
  const gaps = { dynamicCalls: stats.dynamicCalls, unresolvedMemberCalls: stats.unresolvedMemberCalls,
    unlinkedReferences: stats.unlinkedReferences, unresolvedImports: stats.unresolvedImports.length,
    skippedFiles: stats.skippedFiles, syntaxErrors: stats.syntaxErrors?.length ?? 0 }
  return page("overview", args, { ...header, summary, gaps }, {
    folders: [...folders].map(([folder, files]) => ({ folder, files })),
    entryPoints: entryPoints.map(entry), skipped: index.graph.skipped,
  })
}

export function find(index: GraphIndex, args: Args<"find">, header: Fields) {
  const hits = search(index, args.query, Infinity)
  const results = hits.slice(0, args.limit ?? 20).map(h => hit(index, h))
  const sameName = namesakes(index, results.filter(h => h.type === "node").map(h => h.id))
  return page("find", { max_bytes: args.max_bytes }, { ...header, total: hits.length }, { results, ...(sameName.length && { sameName }) })
}

function directCaller(index: GraphIndex, n: BlastNode, targets: Set<string>, sureOnly: boolean) {
  const links = (index.outEdges.get(n.id) ?? []).filter(e => targets.has(e.to) && (!sureOnly || e.certainty === "sure"))
  const first: { line: number; kind: string; to?: string; certainty: string }[] = []
  let sites = 0
  for (const { to, kind, certainty, lines } of links) {
    sites += lines.length
    for (const line of lines.slice(0, 5)) first.push({ line, kind, certainty, ...(targets.size > 1 && { to }) })
  }
  return { signature: short(index.nodeById.get(n.id)!.signature), sites,
    locations: first.sort((a, b) => a.line - b.line).slice(0, 5) }
}

export function radiusAnswer(index: GraphIndex, ids: string[], args: Args<"blast_radius">, header: Fields,
  notices?: { moves: Redirect[]; reused: Reuse[] }) {
  const targets = new Set(ids)
  const radius = blastRadius(index, [...targets], { includeUnsure: args.include_unsure })
  const callers: BlastNode[] = [], tests: BlastNode[] = []
  for (const n of radius.upstream) {
    const list = isTestNode(index, n.id) ? tests : callers
    list.push({ ...n, ...(n.distance === 1 && directCaller(index, n, targets, args.include_unsure === false)) })
  }
  const entries = new Map(index.graph.entryPoints.map(e => [e.id, e]))
  const entryPoints = radius.entryPoints.map(({ id, viaUnsure }) => ({ ...entry(entries.get(id)!), viaUnsure }))
  const sameName = namesakes(index, targets)
  const lists = { ...(sameName.length && { sameName }), entryPoints, tests, callers }
  const info = { ...header, summary: radius.summary, targetCount: targets.size }
  if (!notices) return page("blast_radius", args, info, { targets: [...targets], ...lists })

  // Charge each reuse or redirect to its target. Acknowledging a notice does not change
  // the number or order of items a cursor skips on the next call.
  type TargetRow = { id: string; redirects: Redirect[]; reused: Reuse[] }
  const rows = new Map<string, TargetRow>()
  for (const id of targets) rows.set(id, { id, redirects: [], reused: [] })
  for (const move of notices.moves) rows.get(move.id)!.redirects.push(move)
  for (const reuse of notices.reused) rows.get(reuse.id)!.reused.push(reuse)
  const result = page("blast_radius", args, { ...info, redirects: [], reused: [] }, {
    targets: [...rows.values()], ...lists,
  })
  const shown = result.targets as TargetRow[]
  return { ...result, targets: shown.map(r => r.id), redirects: shown.flatMap(r => r.redirects), reused: shown.flatMap(r => r.reused) }
}

function codeLines(source: NodeSource, args: Args<"function">, info: Fields, lists: Lists) {
  if (source.stale) throw new ToolProblem("The source changed while it was being read. Call function again.")
  const first = args.from_line ?? source.startLine
  if (first < source.startLine || first > source.endLine) {
    throw new ToolProblem(`from_line must be between ${source.startLine} and ${source.endLine}. Use file to read outside a node.`)
  }
  if (args.to_line !== undefined && args.to_line < first) throw new ToolProblem("to_line must be at least the first source line.")
  // Reserve continuation fields and, for a mixed reply, space for the first link and list counts.
  const envelope = { ...info, code: "", fromLine: first, truncated: true, nextLine: source.endLine }
  let room = (args.max_bytes ?? DEFAULT_BYTES) - Buffer.byteLength(JSON.stringify(envelope))
  if (Object.keys(lists).length) room -= 640
  const lines = source.code.split("\n")
  const start = first - source.startLine
  const end = Math.min(source.endLine, args.to_line ?? source.endLine) - source.startLine + 1
  let i = start
  for (; i < Math.min(end, lines.length, start + (args.max_lines ?? 120)); i++) {
    if (args.numbered) lines[i] = `${source.startLine + i}: ${lines[i]}`
    const bytes = Buffer.byteLength(JSON.stringify(lines[i])) - 2 + (i === start ? 0 : 2)
    if (room < bytes) {
      if (i === start) throw new ToolProblem(`Source line ${first} is too long to fit. Increase max_bytes or skip the line.`)
      break
    }
    room -= bytes
  }
  const truncated = i < Math.min(end, lines.length)
  return { code: lines.slice(start, i).join("\n"), fromLine: first, truncated, ...(truncated && { nextLine: source.startLine + i }) }
}

export function functionAnswer(index: GraphIndex, id: string, args: Args<"function">, header: Fields, source?: NodeSource) {
  const n = index.nodeById.get(id)!
  // A line range is independently readable. It never needs an earlier request to suppress repeated links.
  const include = (key: FunctionField) =>
    args.fields ? args.fields.includes(key) : args.file === undefined && args.from_line === undefined
  const direct = (edge: GraphEdge, other: string) => ({
    id: other, kind: edge.kind, certainty: edge.certainty, reason: edge.reason, ...locations(edge.lines),
  })
  const callers = index.inEdges.get(id) ?? []
  const calls = index.outEdges.get(id) ?? []
  const entryPoints = index.entryPointsByNode.get(id) ?? []
  const sameName = namesakes(index, [id])
  const info: Fields = { ...header, id }
  for (const key of ["kind", "file", "startLine", "endLine"] as const) if (include(key)) info[key] = n[key]
  if (args.file) info.file = n.file
  if (include("signature")) info.signature = short(n.signature)
  if (include("doc") && n.doc) info.doc = short(n.doc)
  const lists: Lists = {}
  if (sameName.length) {
    info.sameNameTotal = sameName.length
    lists.sameName = sameName.slice(0, 20)
  }
  if (include("summary")) info.summary = { callers: callers.length, calls: calls.length, externalCalls: n.externalCalls.length,
    dynamicCalls: n.dynamicCalls, entryPoints: entryPoints.length }
  if (include("entryPoints")) lists.entryPoints = entryPoints.map(entry)
  if (include("callers")) lists.callers = callers.map(e => direct(e, e.from))
  if (include("calls")) lists.calls = calls.map(e => direct(e, e.to))
  if (include("externalCalls")) lists.externalCalls = n.externalCalls.slice(0, 30).map(external)
  const code = source && codeLines(source, args, info, lists)
  return page("function", args, { ...info, ...code }, lists)
}

export function trailAnswer(index: GraphIndex, start: TrailStart, end: string[] | undefined, args: Args<"trail">, header: Fields) {
  const includeUnsure = args.include_unsure
  const info = { ...header, ...(header.note ? { order: messages.trail.note } : { note: messages.trail.note }), entryPoint: start.entryPoint }
  const sameName = namesakes(index, [...start.nodes, ...(end ?? [])])
  const related: Lists = sameName.length ? { sameName } : {}
  if (end) {
    const path = pathBetween(index, start, end, { includeUnsure })
    if (!path.found) return page("trail", args, { ...info, ...path }, related)
    const steps = path.steps.map((step, i) => ({ step: i + 1, ...step }))
    return page("trail", args, { ...info, found: true, certainty: path.certainty, summary: { steps: steps.length } }, { steps, ...related })
  }
  const data = trail(index, start, { maxDepth: args.depth, includeUnsure })
  const steps = data.steps.flatMap(({ effects, ...step }, i) => {
    if (!args.all && data.counts.onSpine && !step.onSpine) return []
    return [{ step: i + 1, ...step, ...(effects.length && {
      effects: effects.slice(0, 30).map(external), effectCount: effects.length,
    }) }]
  })
  return page("trail", args, { ...info, summary: data.counts, hidden: data.steps.length - steps.length,
    truncated: data.truncated }, { steps, ...related })
}

function finding(f: Finding) {
  if (f.kind === "cycle") return { state: f.state, kind: f.kind, files: f.files.slice(0, 5), fileCount: f.files.length,
    links: f.links.slice(0, 5), linkCount: f.links.length, newLinks: f.newLinks.slice(0, 5), newLinkCount: f.newLinks.length }
  if (f.kind === "layer") return { ...f, ...locations(f.lines), edges: f.edges.slice(0, 5), edgeCount: f.edges.length }
  return f
}

export function changesAnswer(report: ChangeReport, args: Args<"changes">, header: Fields) {
  const { base, nodes, files, edges, entryPoints, findings, affected } = report
  if (!base || base.kind === "file") throw new ToolProblem("Choose a Git revision, snapshot:<name> or session.")
  const since = base.kind === "session" ? "Since this server first read the project at " + new Date(base.startedAt).toTimeString().slice(0, 8)
    : short(baseLong(base, messages))
  const key = base.kind === "git" ? base.commit : base.kind === "snapshot" ? base.id : base.startedAt
  const fresh = findings.filter(f => f.state === "new")
  const summary = { findings: findings.length, newFindings: fresh.length, nodes: nodes.length, files: files.length,
    addedLinks: edges.added.length, removedLinks: edges.removed.length,
    entries: { added: entryPoints.added.length, removed: entryPoints.removed.length, changed: entryPoints.changed.length }, affected }
  const edge = (e: GraphEdge) => ({ ...e, ...locations(e.lines) })
  return page("changes", args, { ...header, since, base: { kind: base.kind, id: key }, summary }, {
    findings: [...fresh, ...findings.filter(f => f.state !== "new")].map(finding),
    nodes: nodes.map(({ node, ...n }) => ({ ...n, ...(node && { earlierSignature: short(node.signature) }) })),
    files: files.map(({ imports, ...f }) => ({ ...f, ...(imports && {
      imports: { added: imports.added.length, removed: imports.removed.length },
    }) })),
    addedLinks: edges.added.map(edge), removedLinks: edges.removed.map(edge),
    addedEntries: entryPoints.added, changedEntries: entryPoints.changed, removedEntries: entryPoints.removed.map(entry),
    warnings: report.warnings.map(short),
  }, key)
}
