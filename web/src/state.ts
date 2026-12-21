// Canvas state and the model the canvas draws. A plain module: no React and no DOM, so the tests load it in Node.
import type { NodePairing } from "../../src/core/changes/pair.js"
import { blastRadius } from "../../src/core/graph/blast.js"
import { fileView } from "../../src/core/graph/fileView.js"
import { byCode, displayName, type GraphIndex } from "../../src/core/graph/index.js"
import type { ActivityEntry, BlastNode, BlastRadius, ChangeReport, EntryPoint, GraphEdge, GraphNode, NodeKind, SearchHit } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { agentSlice, type AgentSlice } from "./agent/model.js"
import { marksOf, type FileMark, type Marks, type NodeMark } from "./changes/marks.js"

/** How many nodes the tool lays out on the canvas by itself. */
export const CANVAS_BUDGET = 40

export interface CanvasState {
  view: "overview" | "beam" | "changes" | "trail" | "agent"
  activity?: ActivityEntry
  activityPage?: number
  beamTargets: string[]          // ids of graph nodes; used in the view "beam"
  entryPoint?: string            // preserve which route or command was picked, even for a shared handler
  pathTo?: string[]              // a path from the entry to the selection in the beam
  selection: string[]            // ids of selected graph nodes; a click on a file selects all its nodes
  expandedFiles: string[]
  expandedFolders: string[]
  includeUnsure: boolean
  hideTests: boolean
  compact?: boolean              // undefined lets a dense beam open in compact view
  extraUp: number                // clicks on "more above" and "more below" in the beam: each draws `budget` more nodes
  extraDown: number
  extraChanges: number
}

export const initialState: CanvasState = {
  view: "overview", beamTargets: [], selection: [], expandedFiles: [], expandedFolders: [],
  includeUnsure: true, hideTests: false, extraUp: 0, extraDown: 0, extraChanges: 0,
}

export type Action =
  | { type: "select"; ids: string[] } | { type: "clear" }
  | { type: "toggleFile"; path: string } | { type: "toggleFolder"; path: string }
  | { type: "showBeam"; targets: string[]; entryPoint?: string } | { type: "overview" } | { type: "changes" }
  | { type: "showTrail"; targets: string[]; entryPoint?: string; pathTo?: string[] }
  | { type: "showActivity"; entry: ActivityEntry; page?: number }
  | { type: "setCompact"; value: boolean }
  | { type: "setIncludeUnsure"; value: boolean } | { type: "setHideTests"; value: boolean }
  | { type: "more"; direction: "up" | "down" | "changes" } | { type: "collapseAll"; folders?: string[] }

const toggle = (list: string[], item: string) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])

export function reduce(state: CanvasState, action: Action): CanvasState {
  switch (action.type) {
    case "select": return { ...state, selection: action.ids }
    case "clear": return state.view === "trail" || state.selection.length === 0 ? state : { ...state, selection: [] }
    case "toggleFile": return { ...state, expandedFiles: toggle(state.expandedFiles, action.path) }
    case "toggleFolder": return { ...state, expandedFolders: toggle(state.expandedFolders, action.path) }
    case "showBeam":
    case "showTrail":
      return { ...state, view: action.type === "showBeam" ? "beam" : "trail", selection: action.targets,
        activity: undefined, activityPage: undefined,
        beamTargets: action.type === "showBeam" ? action.targets : [], entryPoint: action.entryPoint,
        pathTo: action.type === "showTrail" ? action.pathTo : undefined,
        compact: undefined, extraUp: 0, extraDown: 0, extraChanges: 0 }
    case "showActivity":
    case "changes":
    case "overview": return { ...state, view: action.type === "showActivity" ? "agent" : action.type,
      activity: action.type === "showActivity" ? action.entry : undefined,
      activityPage: action.type === "showActivity" ? action.page ?? 0 : undefined,
      beamTargets: [], selection: [], entryPoint: undefined,
      pathTo: undefined, extraUp: 0, extraDown: 0, extraChanges: 0 }
    case "setCompact": return { ...state, compact: action.value, ...(action.value && { extraUp: 0, extraDown: 0 }) }
    case "setIncludeUnsure": return { ...state, includeUnsure: action.value }
    case "setHideTests": return { ...state, hideTests: action.value, ...(state.activity && { activityPage: 0 }) }
    case "more":
      if (action.direction === "changes") return { ...state, extraChanges: state.extraChanges + 1 }
      return action.direction === "up" ? { ...state, extraUp: state.extraUp + 1 } : { ...state, extraDown: state.extraDown + 1 }
    // back to what the tool shows by itself: the folders it opens on its own (initialFolders) stay open
    case "collapseAll": return { ...state, expandedFiles: [], expandedFolders: action.folders ?? [], extraUp: 0, extraDown: 0, extraChanges: 0 }
  }
}

export type CanvasNode =
  | { id: string; type: "folder"; label: string; parent?: string; expanded: boolean; files: number; dim: boolean; affected: number; mark?: FileMark }
  | { id: string; type: "file"; label: string; parent?: string; expanded: boolean; functions: number; entryPoints: number; isTest: boolean; dim: boolean; affected: number; mark?: FileMark }
  | { id: string; type: "function"; label: string; parent: string; kind: NodeKind; isTest: boolean; dynamicCalls: number; isTarget: boolean; dim: boolean; mark?: NodeMark }
  | { id: string; type: "entry"; label: string; kind: EntryPoint["kind"]; dim: boolean }
  | { id: string; type: "more"; label: string; parent?: string; direction: "up" | "down" | "file" | "changes"; count: number }
export interface CanvasEdge {
  id: string; source: string; target: string; unsure: boolean; count: number; dim: boolean
  mark?: "alert" | "added"; overlay?: true
}
export interface CanvasModel {
  nodes: CanvasNode[]; edges: CanvasEdge[]; radius: BlastRadius | null; totalNodes: number; compact?: boolean; slice?: AgentSlice
}

type FileRow = ReturnType<typeof fileView>["files"][number]

interface Folder {
  path: string
  folders: Map<string, Folder>   // by path
  files: FileRow[]
  total: number                  // files inside at any depth
}

const newFolder = (path: string): Folder => ({ path, folders: new Map(), files: [], total: 0 })

/** The folder tree of the files; the root folder has the path "". */
function folderTree(files: FileRow[]): Folder {
  const root = newFolder("")
  for (const file of files) {
    let folder = root
    folder.total++
    const parts = file.path.split("/")
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/")
      let next = folder.folders.get(path)
      if (!next) folder.folders.set(path, (next = newFolder(path)))
      next.total++
      folder = next
    }
    folder.files.push(file)
  }
  return root
}

/** The files of one overview (all of them, or all but the tests) with their folder tree and paths. */
interface FileSet { files: FileRow[]; paths: Set<string>; tree: Folder }
const fileSet = (files: FileRow[]): FileSet => ({ files, paths: new Set(files.map((f) => f.path)), tree: folderTree(files) })

/** What depends on the index alone. Every click builds the canvas again, so this is computed once for an index. */
interface IndexData {
  view: ReturnType<typeof fileView>
  rows: Map<string, FileRow>     // the row of every file by path
  entries: Map<string, EntryPoint>
  all: FileSet
  folders: Map<string, Folder>   // every folder of the tree of all files by path, the root under ""
  withoutTests?: FileSet         // built the first time the tests are hidden
}
const indexData = new WeakMap<GraphIndex, IndexData>()

function dataOf(index: GraphIndex): IndexData {
  let data = indexData.get(index)
  if (!data) {
    const view = fileView(index)
    const all = fileSet(view.files)
    const folders = new Map<string, Folder>([["", all.tree]])
    const visit = (folder: Folder) => {
      for (const sub of folder.folders.values()) { folders.set(sub.path, sub); visit(sub) }
    }
    visit(all.tree)
    data = { view, rows: new Map(view.files.map((f) => [f.path, f])), entries: new Map(index.graph.entryPoints.map((e) => [e.id, e])), all, folders }
    indexData.set(index, data)
  }
  return data
}

const relativeLabel = (path: string, parentPath: string) => (parentPath === "" ? path : path.slice(parentPath.length + 1))
const withParent = (parent: string | undefined) => (parent === undefined ? {} : { parent })
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))

/** The ids of the canvas nodes of a file and of a folder, and the path they stand for. */
export const fileNodeId = (path: string) => `file:${path}`
export const folderNodeId = (path: string) => `folder:${path}`
const pathOfNode = (id: string) => id.slice(id.indexOf(":") + 1)
const entryNodeId = (entryId: string) => `entry:${entryId}`
const entryIdOf = (nodeId: string) => nodeId.slice("entry:".length)
const MORE_UP = "more:up"
const MORE_DOWN = "more:down"

/**
 * The ids of every graph node of every file under a folder, at any depth: by file path, then as the index holds them.
 * `withTests: false` leaves the test files out: the files the canvas shows while the tests are hidden.
 */
export function nodesInFolder(index: GraphIndex, path: string, withTests: boolean = true): string[] {
  const folder = dataOf(index).folders.get(path)
  if (!folder) return []
  const files: FileRow[] = []
  const collect = (from: Folder) => {
    for (const file of from.files) if (withTests || !file.isTest) files.push(file)
    for (const sub of from.folders.values()) collect(sub)
  }
  collect(folder)
  files.sort((a, b) => byCode(a.path, b.path))
  return files.flatMap((file) => (index.nodesByFile.get(file.path) ?? []).map((n) => n.id))
}

/** The deepest folder that holds all the paths, "" when they share none. */
function commonFolder(paths: string[]): string {
  let common = paths[0].split("/").slice(0, -1)
  for (const path of paths) {
    const folders = path.split("/").slice(0, -1)
    let i = 0
    while (i < common.length && i < folders.length && common[i] === folders[i]) i++
    common = common.slice(0, i)
  }
  return common.join("/")
}

/**
 * The name of a selection, for the summary: the name of a node; the path of a file when all of its nodes are
 * selected; the path of a folder, with "/", when all the nodes of all its files are; otherwise the name of the first
 * node and how many come with it. A file that holds nothing but its `<module>` node is a file, not a node: a click on
 * it selects that one node, and the file's path says more than "<module>". With `hideTests` a folder is the files the
 * canvas shows: the test files are not part of it. With `hideTests` the nodes of test files take no part in the name
 * either, unless the selection holds nothing else: they are dropped first, and what is left is named by the rules
 * above (a folder picked while the tests were shown keeps its name once they are hidden).
 */
export function selectionLabel(index: GraphIndex, ids: string[], hideTests: boolean = false): string {
  const known = [...new Set(ids)].map((id) => index.nodeById.get(id)).filter((n): n is GraphNode => n !== undefined)
  const shown = hideTests ? known.filter((n) => !(index.fileByPath.get(n.file)?.isTest ?? false)) : known
  const nodes = shown.length > 0 ? shown : known
  if (nodes.length === 0) return ""
  const first = nodes[0]
  const loneModule = first.kind === "module" && index.nodesByFile.get(first.file)?.length === 1
  if (nodes.length === 1 && !loneModule) return displayName(first)

  const picked = new Map<string, number>()      // file path -> how many of its nodes are selected
  for (const node of nodes) picked.set(node.file, (picked.get(node.file) ?? 0) + 1)
  if ([...picked].every(([path, count]) => count === index.nodesByFile.get(path)!.length)) {
    const paths = [...picked.keys()]
    if (paths.length === 1) return paths[0]
    const folder = commonFolder(paths)
    if (folder !== "") {
      const inside = nodesInFolder(index, folder, !hideTests)
      const selected = new Set(nodes.map((n) => n.id))
      if (inside.length === selected.size && inside.every((id) => selected.has(id))) return `${folder}/`
    }
  }
  return `${displayName(first)} +${nodes.length - 1}`
}

/**
 * A click selects what the node stands for or starts a trail at an entry point. A "more"
 * node of the beam draws the next nodes on its side; one inside a file stands for nothing. With `hideTests` a folder
 * stands for the files the canvas shows (a file is not affected: a test file is not on it).
 */
export function clickAction(index: GraphIndex, node: CanvasNode, hideTests: boolean = false): Action | null {
  switch (node.type) {
    case "function": return { type: "select", ids: [node.id] }
    case "file": return { type: "select", ids: (index.nodesByFile.get(pathOfNode(node.id)) ?? []).map((n) => n.id) }
    case "folder": return { type: "select", ids: nodesInFolder(index, pathOfNode(node.id), !hideTests) }
    case "entry": {
      const entry = dataOf(index).entries.get(entryIdOf(node.id))
      return entry && entry.nodes.length ? { type: "showTrail", targets: entry.nodes, entryPoint: entry.id } : null
    }
    case "more": return node.direction === "file" ? null : { type: "more", direction: node.direction }
  }
}

/** A file or folder opens or closes only in the overview. The other views always show functions in file frames. */
export function doubleClickAction(node: CanvasNode, view: CanvasState["view"] = "overview"): Action | null {
  if (view !== "overview") return null
  if (node.type === "file") return { type: "toggleFile", path: pathOfNode(node.id) }
  if (node.type === "folder") return { type: "toggleFolder", path: pathOfNode(node.id) }
  return null
}

/** The word that tells what a search hit is: the kind of its node, "file", or the kind of its entry point. */
export function hitKind(index: GraphIndex, hit: SearchHit): string {
  switch (hit.type) {
    case "node": {
      const kind = index.nodeById.get(hit.id)?.kind
      return kind ? m.ui.kinds[kind] : ""
    }
    case "entry": {
      const kind = dataOf(index).entries.get(hit.id)?.kind
      return kind ? m.ui.entryKind[kind] : ""
    }
    case "file": return m.ui.kinds.file
  }
}

export function entryOf(index: GraphIndex, id: string): EntryPoint | undefined {
  return dataOf(index).entries.get(id)
}

export function entryNodes(index: GraphIndex, id: string): string[] {
  return entryOf(index, id)?.nodes ?? []
}

/** A trail pages its roots as well as their calls, so even large entries can open directly. */
export function hitActions(index: GraphIndex, hit: SearchHit): Action[] {
  switch (hit.type) {
    case "node": return index.nodeById.has(hit.id) ? [{ type: "showBeam", targets: [hit.id] }] : []
    case "entry": {
      const entry = entryOf(index, hit.id)
      return entry && entry.nodes.length ? [{ type: "showTrail", targets: entry.nodes, entryPoint: entry.id }] : []
    }
    case "file":
      return index.fileByPath.has(hit.id)
        ? [{ type: "overview" }, { type: "select", ids: (index.nodesByFile.get(hit.id) ?? []).map((n) => n.id) }]
        : []
  }
}

/** A blast radius with the two sets both views read: its targets, and every node of its beam (targets included). */
interface Lit { radius: BlastRadius | null; targets: Set<string>; beam: Set<string> }

/**
 * The blast radius of some nodes. Nodes the graph does not have (a selection kept across a new indexing) are ignored;
 * with none left the radius is null.
 */
function radiusOf(index: GraphIndex, ids: string[], includeUnsure: boolean): Lit {
  const known = ids.filter((id) => index.nodeById.has(id))
  const radius = known.length > 0 ? blastRadius(index, known, { includeUnsure }) : null
  const targets = new Set<string>(radius?.targets)
  const beam = new Set<string>(targets)
  for (const node of radius?.upstream ?? []) beam.add(node.id)
  for (const node of radius?.downstream ?? []) beam.add(node.id)
  return { radius, targets, beam }
}

/** How many of the nodes each file holds, by file path; with `only`, the files in it and no other. */
function countByFile(index: GraphIndex, ids: Set<string>, only?: Set<string>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const id of ids) {
    const path = index.nodeById.get(id)!.file
    if (only === undefined || only.has(path)) counts.set(path, (counts.get(path) ?? 0) + 1)
  }
  return counts
}

/**
 * The edges of the canvas, one per pair of ends: the counts of the links between them add up, and the pair is unsure
 * only when every one of its links is. An edge is dimmed when one of its ends is: `dimmed` must be complete before an
 * edge is added.
 */
function edgeMerger(dimmed: Set<string>) {
  const merged = new Map<string, CanvasEdge>()
  return {
    add(source: string, target: string, count: number, unsure: boolean) {
      if (source === target) return
      const id = `${source}->${target}`
      const edge = merged.get(id)
      if (edge) {
        edge.count += count
        edge.unsure &&= unsure
      } else {
        merged.set(id, { id, source, target, unsure, count, dim: dimmed.has(source) || dimmed.has(target) })
      }
    },
    // An import cycle marks a real edge once, or gets its own curve outside the layout. It adds no calls.
    alert(source: string, target: string) {
      if (source === target) return
      const id = `${source}->${target}`
      const edge = merged.get(id)
      if (edge) edge.mark = "alert"
      else merged.set(id, { id, source, target, unsure: false, count: 1, dim: dimmed.has(source) || dimmed.has(target),
        mark: "alert", overlay: true })
    },
    result: () => [...merged.values()].sort((a, b) => byCode(a.source, b.source) || byCode(a.target, b.target)),
  }
}

/**
 * The overview: a node per file, or per folder when the files are over the budget, with the files the user expanded
 * drawn as frames around their functions, and, with a selection, the shadow: whatever is outside the beam of the
 * selection is dimmed.
 *
 * An expanded file shows its functions in this order: the targets, the rest of the beam, the others; inside a group
 * the ones with more links first, then by line. The first `budget` of them are drawn, the rest stand for one "more"
 * node; a "more" node never stands for a single function: with exactly one over the budget, all of them are drawn. A
 * link goes to the most detailed end that is on the canvas: the function, otherwise its file, otherwise the folder that
 * holds the file. The expanded files do not count against the budget.
 */
function buildOverview(index: GraphIndex, state: CanvasState, budget: number, marks?: Marks): CanvasModel {
  const data = dataOf(index)
  const { files, paths: kept, tree } = state.hideTests ? (data.withoutTests ??= fileSet(data.view.files.filter((f) => !f.isTest))) : data.all

  const { radius, targets, beam } = radiusOf(index, state.selection, state.includeUnsure)
  const inFile = countByFile(index, beam, kept)  // file path -> how many nodes of the beam it holds
  const inFolder = new Map<string, number>()     // folder path -> the same over all the files inside, at any depth
  for (const [path, count] of inFile) {
    for (let folder = folderOf(path); folder !== ""; folder = folderOf(folder)) inFolder.set(folder, (inFolder.get(folder) ?? 0) + count)
  }

  const nodes: CanvasNode[] = []
  const visibleEnd = new Map<string, string>()   // file path -> id of the canvas node that shows it: the file or its folder
  const dimmed = new Set<string>()               // ids of the canvas nodes that are dimmed
  const drawn = new Set<string>()                // ids of the functions that are on the canvas
  const expanded: string[] = []                  // paths of the files that are on the canvas as frames
  const open = new Set(state.expandedFiles)

  const addFunctions = (file: FileRow, fileId: string) => {
    const links = (id: string) => (index.outEdges.get(id)?.length ?? 0) + (index.inEdges.get(id)?.length ?? 0)
    const ranked = (index.nodesByFile.get(file.path) ?? [])
      .map((node) => ({ node, links: links(node.id), group: targets.has(node.id) ? 0 : beam.has(node.id) ? 1 : 2 }))
      .filter(({ node, links }) => node.kind !== "module" || links > 0)
      .sort((a, b) => a.group - b.group || b.links - a.links || a.node.startLine - b.node.startLine || byCode(a.node.id, b.node.id))
    const drawnCount = ranked.length === budget + 1 ? ranked.length : budget    // a "more" node never stands for one function
    for (const { node } of ranked.slice(0, drawnCount)) {
      const dim = radius !== null && !beam.has(node.id)
      nodes.push({
        id: node.id, type: "function", label: displayName(node), parent: fileId, kind: node.kind, isTest: file.isTest,
        dynamicCalls: node.dynamicCalls, isTarget: targets.has(node.id), dim,
      })
      drawn.add(node.id)
      if (dim) dimmed.add(node.id)
    }
    if (ranked.length > drawnCount) {
      const count = ranked.length - drawnCount
      nodes.push({ id: `more:file:${file.path}`, type: "more", label: m.ui.moreFunctions(count), parent: fileId, direction: "file", count })
    }
  }

  const addFile = (file: FileRow, parent: string | undefined, parentPath: string) => {
    const id = fileNodeId(file.path)
    const affected = inFile.get(file.path) ?? 0
    const dim = radius !== null && affected === 0
    const isOpen = open.has(file.path)
    nodes.push({
      id, type: "file", label: relativeLabel(file.path, parentPath), ...withParent(parent), expanded: isOpen,
      functions: file.functions, entryPoints: file.entryPoints, isTest: file.isTest, dim, affected,
    })
    if (dim) dimmed.add(id)
    visibleEnd.set(file.path, id)
    if (isOpen) {
      expanded.push(file.path)
      addFunctions(file, id)
    }
  }
  const hideInside = (folder: Folder, id: string) => {
    for (const file of folder.files) visibleEnd.set(file.path, id)
    for (const sub of folder.folders.values()) hideInside(sub, id)
  }

  if (files.length <= budget) {
    for (const file of [...files].sort((a, b) => byCode(a.path, b.path))) addFile(file, undefined, "")
  } else {
    const openFolders = new Set(state.expandedFolders)
    const addChildren = (folder: Folder, parent: string | undefined) => {
      const children: (Folder | FileRow)[] = [...folder.folders.values(), ...folder.files]
      children.sort((a, b) => byCode(a.path, b.path))
      for (const child of children) {
        if (!("folders" in child)) { addFile(child, parent, folder.path); continue }
        const id = folderNodeId(child.path)
        const isOpen = openFolders.has(child.path)
        const affected = inFolder.get(child.path) ?? 0
        const dim = radius !== null && affected === 0
        nodes.push({
          id, type: "folder", label: relativeLabel(child.path, folder.path), ...withParent(parent),
          expanded: isOpen, files: child.total, dim, affected,
        })
        if (dim) dimmed.add(id)
        if (isOpen) addChildren(child, id)
        else hideInside(child, id)
      }
    }
    addChildren(tree, undefined)
  }

  const edges = edgeMerger(dimmed)

  // The links between files that are not expanded come as they are in the overview, one per pair of files
  const frames = new Set(expanded)
  for (const link of data.view.links) {
    if (!kept.has(link.from) || !kept.has(link.to) || frames.has(link.from) || frames.has(link.to)) continue
    edges.add(visibleEnd.get(link.from)!, visibleEnd.get(link.to)!, link.count, link.unsureOnly)
  }
  // The links of an expanded file are drawn from graph edge to graph edge, each once
  const endOf = (id: string) => {
    if (drawn.has(id)) return id
    const file = index.nodeById.get(id)?.file
    return file === undefined ? undefined : visibleEnd.get(file)
  }
  const frameOf = (id: string) => (drawn.has(id) ? fileNodeId(index.nodeById.get(id)!.file) : undefined)
  const addGraphEdge = (edge: GraphEdge) => {
    const from = endOf(edge.from), to = endOf(edge.to)
    if (from === undefined || to === undefined) return
    if (frameOf(from) === to || frameOf(to) === from) return      // a function that is not drawn, and one in its own frame
    edges.add(from, to, 1, edge.certainty === "unsure")
  }
  for (const path of expanded) {
    for (const node of index.nodesByFile.get(path) ?? []) {
      for (const edge of index.outEdges.get(node.id) ?? []) addGraphEdge(edge)
      for (const edge of index.inEdges.get(node.id) ?? []) {
        const from = index.nodeById.get(edge.from)?.file
        if (from !== undefined && !frames.has(from)) addGraphEdge(edge)      // between two expanded files: seen from the source
      }
    }
  }

  for (const link of marks?.alertLinks ?? []) {
    const from = visibleEnd.get(link.from), to = visibleEnd.get(link.to)
    if (from && to) edges.alert(from, to)
  }
  return { nodes, edges: edges.result(), radius, totalNodes: nodes.length }
}

const COMPACT_SIZE = 12
const DENSE_UNSURE_LINKS = 24

/** In each direction keep a shortest visible path per node. Keep every sure edge, including entry points.
 * Only the drawn links change. The graph, code panel, summary and certainty filter still see the entire beam. */
function compactLinks(edges: CanvasEdge[], targets: Set<string>): CanvasEdge[] {
  const keep = new Set<CanvasEdge>()
  const walk = (from: "source" | "target", to: "source" | "target") => {
    const links = new Map<string, CanvasEdge[]>()
    for (const edge of edges) {
      const list = links.get(edge[from])
      if (list) list.push(edge)
      else links.set(edge[from], [edge])
    }
    const reached = new Set(targets)
    for (const id of reached) {
      for (const edge of links.get(id) ?? []) {
        if (reached.has(edge[to])) continue
        reached.add(edge[to])
        keep.add(edge)
      }
    }
    return reached
  }
  const below = walk("source", "target"), above = walk("target", "source")
  const seen = (id: string) => below.has(id) || above.has(id)
  return edges.filter(edge => !edge.unsure || keep.has(edge) || !seen(edge.source) || !seen(edge.target)
    || (targets.has(edge.source) && targets.has(edge.target)))
}

/**
 * The full beam of `beamTargets`: only the functions of the beam, each inside the frame of its file (the whole path is
 * the label), and above them the entry points the beam affects. The summary, the shadow and the mark follow the
 * selection, not the targets: a click inside the beam dims by the radius of what was clicked and marks it. With nothing
 * selected (or nothing the graph knows) there is no summary and no shadow, and the beam's targets keep the mark: the
 * canvas still shows whose beam it is.
 *
 * With more functions than `budget`, the targets come first (always, all of them), then the nodes of the beam nearest
 * to them, one above and one below by turns, above first. What is left stands for a "more above" and a "more below"
 * node, and each unit of `extraUp` and `extraDown` adds the next `budget` hidden nodes of its side on top of the budget,
 * in the order the radius lists them (the nearest first). A "more" node never stands for a single node: after the nodes
 * opened by hand, a side (above first, then below) that has exactly one node still hidden draws it, and a node on both
 * sides is drawn once. With the tests hidden the nodes of test files are left out before the budget is applied (the
 * targets stay). An entry point is drawn when it has a node on the canvas. An edge from a hidden node above goes from
 * the "more above" node, an edge to a hidden node below goes to the "more below" node; any other edge with a hidden
 * end is not drawn.
 */
function buildBeam(index: GraphIndex, state: CanvasState, budget: number): CanvasModel {
  const data = dataOf(index)
  const lit = radiusOf(index, state.selection, state.includeUnsure)
  const beam = state.beamTargets === state.selection ? lit : radiusOf(index, state.beamTargets, state.includeUnsure)
  if (!beam.radius) return { nodes: [], edges: [], radius: lit.radius, totalNodes: 0 }
  const { upstream, downstream, entryPoints, edges: beamEdges } = beam.radius

  // Which functions are on the canvas
  const inTests = (id: string) => index.fileByPath.get(index.nodeById.get(id)!.file)?.isTest ?? false
  const [above, below] = [upstream, downstream].map((side) => (state.hideTests ? side.filter((n) => !inTests(n.id)) : side))
  let shown = new Set<string>(beam.targets)
  let nextAbove = 0, nextBelow = 0
  for (let fromAbove = true; shown.size < budget && (nextAbove < above.length || nextBelow < below.length); fromAbove = !fromAbove) {
    if (fromAbove && nextAbove < above.length) shown.add(above[nextAbove++].id)
    else if (!fromAbove && nextBelow < below.length) shown.add(below[nextBelow++].id)
  }
  // Choose from the ordinary first page, independent of selection, later pages, and the compact toggle itself.
  let uncertain = 0
  const dense = shown.size > COMPACT_SIZE && beamEdges.some(edge =>
    edge.certainty === "unsure" && shown.has(edge.from) && shown.has(edge.to) && ++uncertain >= DENSE_UNSURE_LINKS)
  // A full page of sure links may also be crowded. Offer the same control, leaving that page open by default.
  const canCompact = dense || (shown.size === budget && budget > COMPACT_SIZE && beam.targets.size <= COMPACT_SIZE)
  const compact = canCompact && (state.compact ?? dense)
  if (compact) shown = new Set([...shown].slice(0, Math.max(beam.targets.size, COMPACT_SIZE)))

  // A whole layer of a wide project is hundreds of nodes, which is no picture: a click draws the next `budget` of them
  const grow = (side: BlastNode[], pages: number) => {
    for (const node of side.filter((n) => !shown.has(n.id)).slice(0, pages * budget)) shown.add(node.id)
  }
  grow(above, state.extraUp)
  grow(below, state.extraDown)
  for (const side of [above, below]) {                       // a "more" node never stands for a single node
    const hidden = side.filter((n) => !shown.has(n.id))
    if (hidden.length === 1) shown.add(hidden[0].id)
  }
  const hiddenAbove = new Set(above.filter((n) => !shown.has(n.id)).map((n) => n.id))
  const hiddenBelow = new Set(below.filter((n) => !shown.has(n.id)).map((n) => n.id))

  // The nodes: the entry points and "more above" in the top row, a frame with its functions per file, "more below"
  const nodes: CanvasNode[] = []
  const dimmed = new Set<string>()
  const litEntries = new Set(lit.radius?.entryPoints.map((e) => e.id))
  const entries: { id: string; nodes: string[] }[] = []       // the entry points that are on the canvas, with their nodes there
  for (const { id } of entryPoints) {
    const entry = data.entries.get(id)
    const onCanvas = entry ? entry.nodes.filter((n) => shown.has(n)) : []
    if (!entry || onCanvas.length === 0) continue
    const dim = lit.radius !== null && !litEntries.has(id)
    nodes.push({ id: entryNodeId(id), type: "entry", label: entry.label, kind: entry.kind, dim })
    if (dim) dimmed.add(entryNodeId(id))
    entries.push({ id: entryNodeId(id), nodes: onCanvas })
  }
  if (hiddenAbove.size > 0) {
    nodes.push({ id: MORE_UP, type: "more", label: m.ui.moreAbove(hiddenAbove.size), direction: "up", count: hiddenAbove.size })
  }
  addFrames(index, shown, lit, lit.radius ? lit.targets : beam.targets, nodes, dimmed)
  if (hiddenBelow.size > 0) {
    nodes.push({ id: MORE_DOWN, type: "more", label: m.ui.moreBelow(hiddenBelow.size), direction: "down", count: hiddenBelow.size })
  }

  // The edges
  const edges = edgeMerger(dimmed)
  for (const edge of beamEdges) {
    const unsure = edge.certainty === "unsure"
    if (shown.has(edge.from) && shown.has(edge.to)) edges.add(edge.from, edge.to, 1, unsure)
    else if (hiddenAbove.has(edge.from) && shown.has(edge.to)) edges.add(MORE_UP, edge.to, 1, unsure)
    else if (shown.has(edge.from) && hiddenBelow.has(edge.to)) edges.add(edge.from, MORE_DOWN, 1, unsure)
  }
  for (const entry of entries) for (const id of entry.nodes) edges.add(entry.id, id, 1, false)

  const links = edges.result()
  return {
    nodes, edges: compact ? compactLinks(links, beam.targets) : links, radius: lit.radius, totalNodes: nodes.length,
    ...(canCompact ? { compact } : {}),
  }
}

/**
 * Whether the full beam can be shown for these targets (the selection of a radius, or the nodes of an entry point
 * picked in the search): the targets, which are always drawn, fit the budget. A folder in a big project selects
 * thousands of nodes; the beam of all of them would not be a picture.
 */
export function beamFits(radius: Pick<BlastRadius, "targets">, budget: number = CANVAS_BUDGET): boolean {
  return radius.targets.length <= budget
}

/** The beam, changes and agent views share frames, selection and shadow. */
function addFrames(index: GraphIndex, shown: Set<string>, lit: Lit, marked: Set<string>, nodes: CanvasNode[], dimmed: Set<string>) {
  const data = dataOf(index)
  const inFile = countByFile(index, lit.beam)
  const shownIn = new Map<string, string[]>()                 // file path -> ids of its functions on the canvas
  for (const id of shown) {
    const path = index.nodeById.get(id)!.file
    const list = shownIn.get(path)
    if (list) list.push(id)
    else shownIn.set(path, [id])
  }
  for (const path of [...shownIn.keys()].sort(byCode)) {
    const row = data.rows.get(path)!
    const frame = fileNodeId(path)
    const affected = inFile.get(path) ?? 0
    const frameDim = lit.radius !== null && affected === 0
    nodes.push({
      id: frame, type: "file", label: path, expanded: true, functions: row.functions, entryPoints: row.entryPoints,
      isTest: row.isTest, dim: frameDim, affected,
    })
    if (frameDim) dimmed.add(frame)
    for (const id of shownIn.get(path)!.sort(byCode)) {
      const node = index.nodeById.get(id)!
      const dim = lit.radius !== null && !lit.beam.has(id)
      nodes.push({
        id, type: "function", label: displayName(node), parent: frame, kind: node.kind, isTest: row.isTest,
        dynamicCalls: node.dynamicCalls, isTarget: marked.has(id), dim,
      })
      if (dim) dimmed.add(id)
    }
  }
}

function framedSet(index: GraphIndex, state: CanvasState, shown: Set<string>, slice?: AgentSlice): CanvasModel {
  const lit = radiusOf(index, state.selection, state.includeUnsure)
  const nodes: CanvasNode[] = []
  const dimmed = new Set<string>()
  addFrames(index, shown, lit, slice?.targets ?? lit.targets, nodes, dimmed)
  const links = edgeMerger(dimmed)
  for (const id of shown) {
    for (const edge of index.outEdges.get(id) ?? []) {
      if (slice && edge.certainty === "unsure" && slice.entry.args.include_unsure === false) continue
      if (shown.has(edge.to)) links.add(id, edge.to, 1, edge.certainty === "unsure")
    }
  }
  return { nodes, edges: links.result(), radius: lit.radius, totalNodes: nodes.length, ...(slice && { slice }) }
}

function buildChanges(index: GraphIndex, state: CanvasState, budget: number, marks: Marks): CanvasModel {
  const order = state.hideTests ? marks.order.filter(id => !index.fileByPath.get(index.nodeById.get(id)!.file)?.isTest) : marks.order
  const limit = budget * (1 + state.extraChanges)
  const shown = new Set(order.slice(0, order.length === limit + 1 ? order.length : limit))
  const model = framedSet(index, state, shown)
  const count = order.length - shown.size
  if (count) model.nodes.push({ id: "more:changes", type: "more", direction: "changes", count, label: m.ui.moreChanges(count) })
  model.totalNodes = model.nodes.length
  for (const edge of model.edges) if (marks.addedEdges.has(edge.id)) edge.mark = "added"
  return model
}

function markNodes(nodes: CanvasNode[], marks: Marks, index: GraphIndex, hideTests: boolean) {
  const folders = new Map<string, Extract<CanvasNode, { type: "folder" }>>()
  for (const node of nodes) {
    if (node.type === "function") node.mark = marks.nodes.get(node.id)
    if (node.type === "file") node.mark = marks.files.get(pathOfNode(node.id))
    if (node.type === "folder") folders.set(pathOfNode(node.id), node)
  }
  if (!folders.size) return
  for (const [file, mark] of marks.files) {
    if (hideTests && index.fileByPath.get(file)?.isTest) continue
    for (let path = folderOf(file); path; path = folderOf(path)) {
      const folder = folders.get(path)
      if (!folder) continue
      const sum = folder.mark ??= { added: 0, changed: 0, alert: false }
      sum.added += mark.added
      sum.changed += mark.changed
      sum.alert ||= mark.alert
    }
  }
}

/** Marks decorate fresh canvas nodes. No view changes the report, index or layout of another. */
export function buildCanvas(index: GraphIndex, state: CanvasState, budget = CANVAS_BUDGET, report?: ChangeReport | null): CanvasModel {
  // Trail lays out an ordered list of visits. It needs neither a file overview nor a blast radius.
  if (state.view === "trail" || (state.view === "changes" && !report?.base)) return { nodes: [], edges: [], radius: null, totalNodes: 0 }
  if (state.view === "agent" && state.activity) {
    const slice = agentSlice(index, state.activity, state.activityPage ?? 0, budget, state.hideTests)
    return framedSet(index, state, new Set(slice.ids), slice)
  }
  const marks = report ? marksOf(report, index) : undefined
  const model = state.view === "beam" ? buildBeam(index, state, budget)
    : state.view === "changes" ? buildChanges(index, state, budget, marks!) : buildOverview(index, state, budget, marks)
  if (marks) markNodes(model.nodes, marks, index, state.hideTests)
  return model
}

/** How many nodes the overview opens folders up to by itself. */
export const FIRST_VIEW_NODES = 24

const biggestFirst = (a: Folder, b: Folder) => b.total - a.total || byCode(a.path, b.path)

/**
 * The folders the overview opens by itself. From every folder collapsed, it opens, one at a time, the collapsed
 * folder on the canvas with the most files whose opening keeps the canvas within the smaller of FIRST_VIEW_NODES and
 * `budget` (within `budget` while the canvas is a single box: one collapsed folder and nothing else but opened
 * folders). It counts with the folder tree: opening a folder adds its direct children.
 */
export function initialFolders(index: GraphIndex, budget: number = CANVAS_BUDGET): string[] {
  const { files, tree: root } = dataOf(index).all
  if (files.length <= budget) return []
  const collapsed = new Set(root.folders.values())
  let nodes = root.folders.size + root.files.length
  let fileNodes = root.files.length
  const opened: string[] = []
  for (;;) {
    const singleBox = collapsed.size === 1 && fileNodes === 0
    const limit = singleBox ? budget : Math.min(FIRST_VIEW_NODES, budget)
    const next = [...collapsed].sort(biggestFirst).find((f) => nodes + f.folders.size + f.files.length <= limit)
    if (!next) return opened.sort(byCode)
    collapsed.delete(next)
    for (const sub of next.folders.values()) collapsed.add(sub)
    nodes += next.folders.size + next.files.length
    fileNodes += next.files.length
    opened.push(next.path)
  }
}

export interface Carried { state: CanvasState; lost: number }

/**
 * The state after a new indexing. A selected node, a target of the beam: with an unambiguous pair it becomes the
 * paired id; with an ambiguous pair it is dropped and counted in `lost`; without a pair it is dropped silently. An
 * expanded file follows `pairing.files`; a folder stays when the new graph has a file under it. A beam whose targets
 * are all gone goes back to the overview.
 *
 * An id is not a function: two same-named methods that swap places exchange their ids, so the state follows the
 * pairing of the two graphs. A node that is both selected and a target of the beam counts once in `lost`.
 */
export function carryOver(state: CanvasState, pairing: NodePairing, index: GraphIndex): Carried {
  const data = dataOf(index)
  const lost = new Set<string>()        // ids of the earlier graph whose pair was made by order alone
  const follow = (ids: string[]) => ids.flatMap((id) => {
    const pair = pairing.after(id)
    if (pair?.ambiguous) { lost.add(id); return [] }
    return pair ? [pair.after] : []
  })
  const beamTargets = follow(state.beamTargets)
  const carried: CanvasState = {
    ...state,
    selection: follow(state.selection),
    beamTargets,
    expandedFiles: state.expandedFiles.flatMap((path) => pairing.files.get(path) ?? []),
    expandedFolders: state.expandedFolders.filter((path) => path !== "" && data.folders.has(path)),
  }
  // An entry id may have been reused by a different handler when two equal routes traded places.
  if (state.entryPoint) {
    const paired = state.view === "trail" ? carried.selection : beamTargets
    const entry = data.entries.get(state.entryPoint)
    if (!entry || paired.length !== entry.nodes.length || paired.some((id, i) => id !== entry.nodes[i])) {
      return { state: reduce(carried, { type: "overview" }), lost: Math.max(1, lost.size) }
    }
  }
  if (state.pathTo) carried.pathTo = follow(state.pathTo)
  if (state.view === "trail" && (!carried.selection.length || carried.pathTo?.length === 0)) {
    return { state: reduce(carried, { type: "overview" }), lost: Math.max(1, lost.size) }
  }
  const next = state.view === "beam" && beamTargets.length === 0 ? { ...carried, view: "overview" as const, extraUp: 0, extraDown: 0 } : carried
  return { state: next, lost: lost.size }
}

/** The canvas node that shows a file: its own node, otherwise the nearest folder node that holds it; undefined when the canvas shows neither. */
export function fileStandIn(model: CanvasModel, path: string): string | undefined {
  const ids = new Set(model.nodes.map((n) => n.id))
  if (ids.has(fileNodeId(path))) return fileNodeId(path)
  for (let folder = folderOf(path); folder !== ""; folder = folderOf(folder)) {
    if (ids.has(folderNodeId(folder))) return folderNodeId(folder)
  }
  return undefined
}

/** The canvas node that shows a graph node: the node itself when it is drawn, otherwise what shows its file. */
export function standIn(index: GraphIndex, model: CanvasModel, id: string): string | undefined {
  const node = index.nodeById.get(id)
  if (!node) return undefined
  return model.nodes.some((n) => n.id === id) ? id : fileStandIn(model, node.file)
}
