// The ELK layout of the canvas. A plain module: the worker is created on the first layout, so the tests can load this
// file in Node.
import ELK, { type ELK as ElkEngine, type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk-api.js"
import { byCode } from "../../src/core/graph/index.js"
import { messages as m } from "../../src/i18n/index.js"
import type { CanvasModel, CanvasNode } from "./state.js"
import type { View } from "./viewport.js"

export interface Box { x: number; y: number; width: number; height: number }

// Sizes in px. The widths of characters are estimates for the fonts of styles.css (mono 13 px and 12 px, sans 12 px),
// rounded up so that a label fits; one that does not fit the cap is cut with an ellipsis by CSS.
const NODE_SIZE = {
  labelChar: 7.9,                // mono 13 px: node labels
  smallChar: 7.3,                // mono 12 px: the second row of a file or a folder
  sansChar: 7,                   // sans 12 px: the text of a "more" node
  paddingX: 24,                  // left and right padding together
  gap: 10,                       // between the parts of a second row
  maxWidth: 280,
  minWidth: 96,
  height: { folder: 52, file: 48, function: 30, entry: 28, more: 28 },
  frameTitle: 30,                // the title row of an expanded file or folder
  framePadding: 14,
} as const

const S = NODE_SIZE
const textWidth = (chars: number, char: number) => Math.ceil(S.paddingX + chars * char)
export const captionRoom = (width: number = S.maxWidth) => Math.max(6, Math.floor((width - S.paddingX) / S.labelChar))
const rowWidth = (parts: string[]) =>
  Math.ceil(S.paddingX + parts.reduce((sum, p) => sum + p.length * S.smallChar, 0) + S.gap * (parts.length - 1))
const capped = (width: number) => Math.min(S.maxWidth, Math.max(S.minWidth, width))

/**
 * The texts of the second row of a file: its function count, and the count of the beam that a selection shows in its
 * place. The beam counts the `<module>` node too, so it can exceed the function count by one.
 */
function fileRows(node: Extract<CanvasNode, { type: "file" }>): string[][] {
  const marks = [...(node.entryPoints > 0 ? [`▶ ${node.entryPoints}`] : []), ...(node.isTest ? [m.ui.testFile] : [])]
  return [[m.ui.functionCount(node.functions), ...marks], [m.ui.affectedInFile(node.functions + 1), ...marks]]
}

/** The width and height of a node that is not a frame. Depends only on what a selection cannot change. */
function nodeSize(node: CanvasNode): { width: number; height: number } {
  switch (node.type) {
    case "file": {
      const width = Math.max(textWidth(node.label.length, S.labelChar), ...fileRows(node).map(rowWidth))
      return { width: capped(width), height: S.height.file }
    }
    case "folder": {
      // the label ends with "/"; the count of affected functions in a folder is bounded by five digits
      const width = Math.max(textWidth(node.label.length + 1, S.labelChar),
        rowWidth([m.ui.fileCount(node.files)]), rowWidth([m.ui.affectedInFile(99999)]))
      return { width: capped(width), height: S.height.folder }
    }
    case "function":
      return { width: capped(textWidth(node.label.length + (node.dynamicCalls > 0 ? 2 : 0), S.labelChar)), height: S.height.function }
    case "entry":
      return { width: capped(textWidth(`▶ ${m.ui.entryKind[node.kind]} ${node.label}`.length, S.labelChar)), height: S.height.entry }
    case "more":
      return { width: capped(textWidth(node.label.length, S.sansChar)), height: S.height.more }
  }
}

/**
 * The minimum size of a frame (an expanded file or folder): its title row fits. ELK turns the minimum size of a node that
 * has children on its side when it lays the hierarchy out in one run going down, so `toElkGraph` hands it over as
 * (height, width); the test "a frame is as wide as its title" runs ELK and fails if a new version stops doing so.
 */
function frameMinimum(node: CanvasNode): { width: number; height: number } {
  const chars = node.label.length + (node.type === "folder" ? 1 : 0)
  return { width: capped(textWidth(chars, S.labelChar)), height: S.frameTitle + 2 * S.framePadding }
}

/** The space between two nodes side by side, in px. */
const NODE_GAP = 28

/**
 * The spacing of the root, repeated on every frame so that rows inside a frame stand as far apart as outside it. Link
 * lines run 4 px apart, to keep wide views narrower.
 */
const SPACING = {
  "elk.spacing.nodeNode": String(NODE_GAP),
  "elk.layered.spacing.nodeNodeBetweenLayers": "56",
  "elk.spacing.edgeNode": "20",
  "elk.spacing.edgeEdge": "4",
  "elk.layered.spacing.edgeEdgeBetweenLayers": "4",
}

/** How wide a row of the parts that nothing links may be, in px. */
const ROW_WIDTH = 1600

/**
 * The rows of a beam that hold only what ELK is told to put there: the entry points and the "more above" node are the
 * first layer, the "more below" node the last. Only nodes with these constraints are in those layers.
 */
function rowOptions(node: CanvasNode): Record<string, string> | undefined {
  const layer = "elk.layered.layering.layerConstraint"
  if (node.type === "entry" || (node.type === "more" && node.direction === "up")) return { [layer]: "FIRST_SEPARATE" }
  if (node.type === "more" && node.direction === "down") return { [layer]: "LAST_SEPARATE" }
  return undefined
}

/**
 * The links nobody draws that stand the parts of a container that nothing links in rows no wider than ROW_WIDTH.
 * A container is the top level ("") or a frame; `childrenOf` gives the children of each, in the order of
 * `toElkGraph`.
 *
 * A link of the model joins, in the lowest container that holds both its ends, the two children that are or hold them;
 * every node on the way from an end up to that child has a link out of its own container and is bound. Children that a
 * chain of such links joins are one part, and a part is free when none of its members is bound. A container with a
 * child held in its layer (the top level of a beam) gets no rows. The free parts fill rows in the order of their first
 * member, each counting the widest of its members times the square root of their count rounded up, plus NODE_GAP; a
 * part that would bring a row that holds one already over ROW_WIDTH starts the next row. Part `i` of row `r` hangs
 * under part `min(i, last)` of row `r - 1`: a link from the bottom of the part above (its last member with no link to
 * another member, otherwise its last member) to the top of this one (its first member no other member links to,
 * otherwise its first member), with the id `row:<container id>:<r>:<i>`, the top level being `root`.
 */
function rowLinks(childrenOf: Map<string, CanvasNode[]>, edges: CanvasModel["edges"]): ElkExtendedEdge[] {
  const containerOf = new Map<string, string>()        // node id -> the id of its container, "" for the top level
  for (const [container, children] of childrenOf) for (const child of children) containerOf.set(child.id, container)
  /** The node and every container above it: [id, its container, …, ""]; just [id] for a node the model does not have. */
  const path = (id: string) => {
    const list = [id]
    for (let at = containerOf.get(id); at !== undefined; at = containerOf.get(at)) list.push(at)
    return list
  }

  const joins = new Map<string, [string, string][]>()  // container -> the pairs of its children a link joins, source first
  const bound = new Set<string>()
  for (const edge of edges) {
    const from = path(edge.source), to = path(edge.target)
    const holdsTarget = new Set(to.slice(1))
    const at = from.findIndex((id, i) => i > 0 && holdsTarget.has(id))
    if (at < 0) continue
    const container = from[at], back = to.indexOf(container)
    const source = from[at - 1], target = to[back - 1]
    if (source === target) continue
    for (const id of [...from.slice(0, at - 1), ...to.slice(0, back - 1)]) bound.add(id)
    const list = joins.get(container)
    if (list) list.push([source, target])
    else joins.set(container, [[source, target]])
  }

  const links: ElkExtendedEdge[] = []
  for (const container of [...childrenOf.keys()].sort(byCode)) {
    const children = [...childrenOf.get(container)!].sort((a, b) => byCode(a.id, b.id))
    if (children.some((child) => rowOptions(child) !== undefined)) continue

    const pairs = joins.get(container) ?? []
    const group = new Map(children.map((child) => [child.id, child.id]))
    const find = (id: string): string => {
      const up = group.get(id)!
      if (up === id) return id
      const top = find(up)
      group.set(id, top)
      return top
    }
    for (const [source, target] of pairs) group.set(find(source), find(target))
    const parts = new Map<string, CanvasNode[]>()      // by the root of the group, in the order of the first member
    for (const child of children) {
      const root = find(child.id)
      const list = parts.get(root)
      if (list) list.push(child)
      else parts.set(root, [child])
    }

    const widthOf = (node: CanvasNode) => (childrenOf.has(node.id) ? frameMinimum(node) : nodeSize(node)).width
    const rows: CanvasNode[][][] = [[]]
    let used = 0
    for (const part of parts.values()) {
      if (part.some((member) => bound.has(member.id))) continue
      const width = Math.max(...part.map(widthOf)) * Math.ceil(Math.sqrt(part.length)) + NODE_GAP
      if (used > 0 && used + width > ROW_WIDTH) {
        rows.push([])
        used = 0
      }
      rows[rows.length - 1].push(part)
      used += width
    }

    const linksOut = new Set(pairs.map(([source]) => source)), linksIn = new Set(pairs.map(([, target]) => target))
    const bottom = (part: CanvasNode[]) => [...part].reverse().find((m) => !linksOut.has(m.id)) ?? part[part.length - 1]
    const top = (part: CanvasNode[]) => part.find((m) => !linksIn.has(m.id)) ?? part[0]
    const id = container === "" ? "root" : container
    for (let r = 1; r < rows.length; r++) {
      rows[r].forEach((part, i) => {
        const above = rows[r - 1][Math.min(i, rows[r - 1].length - 1)]
        links.push({ id: `row:${id}:${r}:${i}`, sources: [bottom(above).id], targets: [top(part).id] })
      })
    }
  }
  return links
}

export function toElkGraph(model: CanvasModel): ElkNode {
  const ids = new Set(model.nodes.map((n) => n.id))
  const childrenOf = new Map<string, CanvasNode[]>()   // "" is the root
  for (const node of model.nodes) {
    const parent = "parent" in node && node.parent !== undefined && ids.has(node.parent) ? node.parent : ""
    const list = childrenOf.get(parent)
    if (list) list.push(node)
    else childrenOf.set(parent, [node])
  }

  const toElk = (node: CanvasNode): ElkNode => {
    const children = childrenOf.get(node.id)
    if (!children) {
      const row = rowOptions(node)
      return { id: node.id, ...nodeSize(node), ...(row ? { layoutOptions: row } : {}) }
    }
    const min = frameMinimum(node)
    return {
      id: node.id,
      layoutOptions: {
        ...SPACING,               // a nested graph does not inherit the root's spacing
        "elk.padding": `[top=${S.frameTitle + S.framePadding / 2},left=${S.framePadding},bottom=${S.framePadding},right=${S.framePadding}]`,
        "elk.nodeSize.constraints": "[MINIMUM_SIZE]",
        "elk.nodeSize.minimum": `(${min.height},${min.width})`,
      },
      children: level(children),
    }
  }
  const level = (nodes: CanvasNode[]): ElkNode[] => [...nodes].sort((a, b) => byCode(a.id, b.id)).map(toElk)

  // A cycle drawn over the diagram cannot join two rows or change any of the boxes.
  const structural = model.edges.filter(edge => !edge.overlay)
  const edges: ElkExtendedEdge[] = structural
    .sort((a, b) => byCode(a.id, b.id))
    .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
  edges.push(...rowLinks(childrenOf, structural))      // after the edges of the model; the canvas never draws them

  return {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      ...SPACING,
      "elk.padding": "[top=0,left=0,bottom=0,right=0]",
    },
    children: level(childrenOf.get("") ?? []),
    edges,
  }
}

/** What a layout needs of ELK. */
export interface LayoutEngine {
  elk: Pick<ElkEngine, "layout" | "terminateWorker">
  broken: Promise<never>         // rejects when the worker itself fails (it did not load, or it threw outside ELK)
}

/** Where layouts take their engine from: the engine in use, and how to start a new one. */
export interface EngineSlot { current?: LayoutEngine; start(): LayoutEngine }

/** The ELK API on the page; ELK itself runs in the worker of layout.worker.ts. */
function startEngine(): LayoutEngine {
  let fail: (reason: Error) => void = () => {}
  const broken = new Promise<never>((_, reject) => { fail = reject })
  broken.catch(() => {})        // a worker that breaks while no layout waits is not an unhandled rejection
  const elk = new ELK({
    workerFactory: () => {
      const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })
      worker.addEventListener("error", (event) => fail(new Error(event.message || "The layout worker failed")))
      return worker
    },
  })
  return { elk, broken }
}

/** The page's engine: ELK in a Web Worker. */
const workerEngine: EngineSlot = { start: startEngine }

/**
 * The engine in use, started when there is none. An engine that breaks is dropped and its worker ended at once, whether
 * a layout waits on it or not: the next layout starts a new one.
 */
function engineOf(slot: EngineSlot): LayoutEngine {
  if (slot.current) return slot.current
  const started = slot.start()
  slot.current = started
  started.broken.catch(() => {
    if (slot.current === started) slot.current = undefined
    started.elk.terminateWorker()
  })
  return started
}

export interface Point { x: number; y: number }
export interface CanvasLayout {
  boxes: Record<string, Box>     // by node id, as layoutCanvas returns them
  routes: Record<string, Point[]> // by edge id: the route ELK found around the nodes, absolute, from source to target
}

/**
 * Lays the model out with ELK in a Web Worker: the boxes of layoutCanvas and the routes of the edges. A layout that ELK
 * rejects rejects alone: the worker and the other layouts go on. When the worker itself fails, every layout waiting on
 * it rejects, the worker is dropped and the next call starts a new one (engineOf). `slot` is where the engine comes
 * from: the page's worker, or a fake engine in a test.
 */
export async function layoutCanvasWithRoutes(model: CanvasModel, slot: EngineSlot = workerEngine): Promise<CanvasLayout> {
  const current = engineOf(slot)
  const result: ElkNode = await Promise.race([current.elk.layout(toElkGraph(model)), current.broken])

  const boxes: Record<string, Box> = {}
  const origin = new Map<string, Point>([[result.id, { x: 0, y: 0 }]])   // absolute top-left corner by node id
  const collect = (nodes: ElkNode[] | undefined, parent: Point) => {
    for (const n of nodes ?? []) {
      const box = { x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0 }
      boxes[n.id] = box
      const at = { x: parent.x + box.x, y: parent.y + box.y }
      origin.set(n.id, at)
      collect(n.children, at)
    }
  }
  collect(result.children, { x: 0, y: 0 })

  // The points of an edge are relative to its container, the node ELK placed it in
  const routes: Record<string, Point[]> = {}
  for (const edge of (result.edges ?? []) as ElkExtendedEdge[]) {
    const at = origin.get(edge.container ?? result.id) ?? { x: 0, y: 0 }
    const points = (edge.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint])
    if (points.length >= 2) routes[edge.id] = points.map((p) => ({ x: at.x + p.x, y: at.y + p.y }))
  }
  return { boxes, routes }
}

/** Exactly what the layout depends on: node ids, nesting, sizes and edge ids, not `dim`. */
export function layoutKey(model: CanvasModel): string {
  return JSON.stringify(toElkGraph(model))
}

/** A finished layout with the model it was made for and that model's layout key. */
export interface LaidOut { key: string; model: CanvasModel; layout: CanvasLayout }

/**
 * The model the canvas draws: null before the first layout, the given model on a layout made for its key, otherwise
 * the model that was laid out.
 */
export function modelToDraw(model: CanvasModel, key: string, laidOut: LaidOut | null): CanvasModel | null {
  if (!laidOut) return null
  return laidOut.key === key ? model : laidOut.model
}

/** What the viewport does when a layout comes on: it is fitted again, or it follows the corner of one node. */
export type Move = { kind: "fit"; viewport: View } | { kind: "keep"; before: Point; after: Point }

/**
 * How the viewport follows a new layout. None for the first one: the canvas opens at its fit. When the layout was made
 * for an action that came from the canvas node `anchor` (the node a click or a double click was made on) and both
 * layouts have it, the viewport keeps the corner of that node where it is. Every other layout is fitted again (`fit`
 * is the fit of the new layout).
 */
export function moveFor(previous: LaidOut | null, next: LaidOut, anchor: string | undefined, fit: View): Move | null {
  if (!previous) return null
  const before = anchor === undefined ? undefined : absoluteCorner(previous.model, previous.layout.boxes, anchor)
  const after = anchor === undefined ? undefined : absoluteCorner(next.model, next.layout.boxes, anchor)
  return before && after ? { kind: "keep", before, after } : { kind: "fit", viewport: fit }
}

/** The parent of every node of the model by id (undefined for a node at the top). */
const parentsOf = (model: CanvasModel): Map<string, string | undefined> =>
  new Map(model.nodes.map((node) => [node.id, "parent" in node ? node.parent : undefined]))

function cornerIn(parentOf: Map<string, string | undefined>, boxes: Record<string, Box>, id: string): Point | undefined {
  let x = 0, y = 0
  for (let at: string | undefined = id; at !== undefined;) {
    const box: Box | undefined = boxes[at]
    if (!box) return undefined
    x += box.x
    y += box.y
    const parent = parentOf.get(at)
    at = parent !== undefined && parentOf.has(parent) ? parent : undefined    // as toElkGraph: a missing parent means the root
  }
  return { x, y }
}

/** Counts and change signs share the same space on an edge. */
export function edgeLabel(edge: CanvasModel["edges"][number]): string | undefined {
  const count = edge.count > 1 ? String(edge.count) : ""
  return edge.mark ? m.ui.changeSign[edge.mark] + (count ? " " + count : "") : count || undefined
}

interface LabelPoint extends Point { leader?: Point }

/** The point at a given distance from the start of a polyline, ignoring zero-length segments. */
function along(points: Point[], lengths: number[], distance: number): Point {
  for (let i = 0; i < lengths.length; i++) {
    if (distance <= lengths[i]) {
      const a = points[i], b = points[i + 1]
      const t = distance / (lengths[i] || 1)
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    }
    distance -= lengths[i]
  }
  return points[points.length - 1]
}

/** Try the middle first, then move along the same line. Only a packed short line needs a leader. */
export function edgeLabels(model: CanvasModel, layout: CanvasLayout): Map<string, LabelPoint> {
  const positions = new Map<string, LabelPoint>()
  const labelled = model.edges.filter(edge => edgeLabel(edge))
  if (!labelled.length) return positions
  const parents = parentsOf(model)
  const occupied: Box[] = []
  for (const node of model.nodes) {
    const at = cornerIn(parents, layout.boxes, node.id)
    if (!at) continue
    const box = layout.boxes[node.id]
    const frame = (node.type === "file" || node.type === "folder") && node.expanded
    occupied.push({ ...at, width: box.width, height: frame ? S.frameTitle : box.height })
  }
  for (const edge of labelled) {
    const points = layout.routes[edge.id]
    if (!points || points.length < 2) continue
    const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
    const half = lengths.reduce((sum, n) => sum + n, 0) / 2
    const width = Math.ceil(edgeLabel(edge)!.length * S.smallChar) + 14
    const place = (point: LabelPoint) => {
      const x = point.x - width / 2, y = point.y - 11
      if (occupied.some(b => x < b.x + b.width && x + width > b.x && y < b.y + b.height && y + 22 > b.y)) return false
      occupied.push({ x, y, width, height: 22 })
      positions.set(edge.id, point)
      return true
    }
    const middle = along(points, lengths, half)
    if (place(middle)) continue
    for (let delta = Math.max(12, half / 48); delta < half; delta += Math.max(12, half / 48)) {
      if (place(along(points, lengths, half - delta)) || place(along(points, lengths, half + delta))) break
    }
    if (positions.has(edge.id)) continue
    for (let step = 1; ; step++) {
      const dy = step * 22, dx = step * width
      if (place({ ...middle, y: middle.y - dy, leader: middle }) || place({ ...middle, y: middle.y + dy, leader: middle })
        || place({ ...middle, x: middle.x - dx, leader: middle }) || place({ ...middle, x: middle.x + dx, leader: middle })) break
    }
  }
  return positions
}

/** The top left corner of a node in canvas coordinates, or undefined when the layout has no box for it. */
export function absoluteCorner(model: CanvasModel, boxes: Record<string, Box>, id: string): Point | undefined {
  return cornerIn(parentsOf(model), boxes, id)
}

/** The box around the given nodes in canvas coordinates; undefined when the layout has a box for none of them. */
export function boxAround(model: CanvasModel, boxes: Record<string, Box>, ids: string[]): Box | undefined {
  const parentOf = parentsOf(model)
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const id of ids) {
    const corner = cornerIn(parentOf, boxes, id)
    if (!corner) continue
    left = Math.min(left, corner.x)
    top = Math.min(top, corner.y)
    right = Math.max(right, corner.x + boxes[id].width)
    bottom = Math.max(bottom, corner.y + boxes[id].height)
  }
  return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * Lays the model out with ELK in a Web Worker. The box of a node with a parent is relative to the parent's box,
 * the other boxes are absolute.
 */
export async function layoutCanvas(model: CanvasModel): Promise<Record<string, Box>> {
  return (await layoutCanvasWithRoutes(model)).boxes
}
