// Draws a CanvasModel with React Flow at the boxes of the ELK layout; edges follow the routes ELK found.
import {
  BaseEdge, Background, BackgroundVariant, getBezierPath, MarkerType, MiniMap, ReactFlow, useReactFlow,
  type Edge, type EdgeProps, type EdgeTypes, type NodeMouseHandler,
} from "@xyflow/react"
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { messages as m } from "../../../src/i18n/index.js"
import {
  boxAround, layoutCanvasWithRoutes, layoutKey as keyOf, modelToDraw, moveFor, type CanvasLayout, type LaidOut, type Move, type Point,
} from "../layout.js"
import type { CanvasModel, CanvasNode } from "../state.js"
import {
  bringIntoView, keepCorner, keepWhole, MAP_CORNER, MAP_HEIGHT, MAP_MARGIN, MAP_WIDTH, readableFit, showsAll, type Rect, type View,
} from "../viewport.js"
import { nodeTypes, type FlowNode } from "./nodes.js"

export interface CanvasProps {
  model: CanvasModel
  /**
   * The id of the canvas node that the last action came from: the node a click or a double click was made on. The
   * layout made for that action keeps the top left corner of this node where it is in the window, instead of fitting
   * the whole graph again. None for an action that came from anywhere else.
   */
  anchor?: string
  /**
   * Ids of canvas nodes that an automatic fit puts in the middle of the window when the graph is too big to show whole
   * at a readable zoom (the targets of a beam). Read, like `anchor`, from the render that asked for the layout.
   */
  focus?: string[]
  /**
   * Canvas nodes to bring into sight: when `seq` changes, the view moves at the same zoom by the smallest shift that
   * puts the box around them inside the window (bringIntoView). While the layout of the model is on its way this waits
   * until that layout has come on and made its own move. Nodes the layout does not have are left out of the box; a
   * request with none it has is ignored.
   */
  reveal?: { ids: string[]; seq: number }
  onFirstLayout?(): void
  onNodeClick(node: CanvasNode): void
  onNodeDoubleClick(node: CanvasNode): void
  onPaneClick(): void
}

/** A React Flow edge of the canvas: `points` is its ELK route, when the layout has one for it. */
export type FlowEdge = Edge<{ points?: Point[] }, "routed">

const MIN_ZOOM = 0.05
const MAX_ZOOM = 2
const CORNER = 6               // radius of the bends of a route

/** An SVG path through the points with rounded bends, and the point halfway along it for the label. */
function routePath(points: Point[]): { path: string; middle: Point } {
  let path = `M ${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]]
    const r = Math.min(CORNER, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2)
    const toward = (from: Point, to: Point) => {
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1
      return { x: from.x + ((to.x - from.x) * r) / length, y: from.y + ((to.y - from.y) * r) / length }
    }
    const before = toward(b, a), after = toward(b, c)
    path += ` L ${before.x} ${before.y} Q ${b.x} ${b.y} ${after.x} ${after.y}`
  }
  const last = points[points.length - 1]
  path += ` L ${last.x} ${last.y}`

  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
  let rest = lengths.reduce((a, b) => a + b, 0) / 2
  let middle = points[0]
  for (let i = 0; i < lengths.length; i++) {
    if (rest <= lengths[i]) {
      const t = lengths[i] === 0 ? 0 : rest / lengths[i]
      middle = { x: points[i].x + (points[i + 1].x - points[i].x) * t, y: points[i].y + (points[i + 1].y - points[i].y) * t }
      break
    }
    rest -= lengths[i]
  }
  return { path, middle }
}

function RoutedEdge(props: EdgeProps<FlowEdge>) {
  const points = props.data?.points
  let path: string, labelX: number, labelY: number
  if (points && points.length >= 2) {
    const route = routePath(points)
    path = route.path
    labelX = route.middle.x
    labelY = route.middle.y
  } else {
    [path, labelX, labelY] = getBezierPath(props)
  }
  return (
    <BaseEdge path={path} markerEnd={props.markerEnd} interactionWidth={0} label={props.label}
      labelX={labelX} labelY={labelY} labelBgPadding={[4, 1]} labelBgBorderRadius={2} />
  )
}

const edgeTypes: EdgeTypes = { routed: RoutedEdge }

/** The map is drawn with the numbers the moves of the view keep it out of the way by (MAP_CORNER in viewport.ts). */
const MAP_STYLE = { width: MAP_WIDTH, height: MAP_HEIGHT, margin: MAP_MARGIN }

/** The box around the top-level boxes of the layout, in canvas coordinates. */
function contentBox(model: CanvasModel, layout: CanvasLayout): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const node of model.nodes) {
    if ("parent" in node && node.parent !== undefined) continue
    const b = layout.boxes[node.id]
    left = Math.min(left, b.x); top = Math.min(top, b.y)
    right = Math.max(right, b.x + b.width); bottom = Math.max(bottom, b.y + b.height)
  }
  return left === Infinity ? { x: 0, y: 0, width: 0, height: 0 } : { x: left, y: top, width: right - left, height: bottom - top }
}

/** In the map, an expanded file or folder is an outline, so that its children show; a dimmed node is faint. */
const mapClass = (flowNode: FlowNode) => {
  const node = flowNode.data.node
  const frame = (node.type === "file" || node.type === "folder") && node.expanded
  return [frame && "frame", node.type !== "more" && node.dim && "dim", node.type === "function" && node.isTarget && "target"]
    .filter(Boolean).join(" ")
}

/** A layout that has just come on: how the viewport follows it, and the window and the content its view is judged by. */
interface Landing { move: Move | null; start: View; content: Rect; width: number; height: number }

/** A request to bring a box of the layout on the screen into sight; `box` is undefined when the layout has no such node. */
interface Reveal { seq: number; box: Rect | undefined }

const sizeOf = (element: HTMLElement | null) => ({ width: element?.clientWidth ?? 0, height: element?.clientHeight ?? 0 })

/**
 * Moves the viewport for a new layout, in the same flush in which React Flow takes the nodes of that layout from its
 * props (its own effects run first): nothing is painted between the new positions and the new viewport.
 *
 * When the canvas changes size (the code panel opens or closes, the window is resized), a graph that fits the new
 * window at the same zoom is kept wholly in sight (keepWhole). A reveal is computed for the size the canvas has at that
 * moment, on the view keepWhole gives for it (so a reveal is never made against a graph that is about to move): the
 * node's box is brought into the window, and when that view does not show the whole graph (the map will be on), clear
 * of the map's corner as well. A view that keeps the corner of a node and a moved one may leave part of the graph out
 * of the window: `onWhole` says whether it shows all.
 */
function ViewportFollower({ landing, reveal, wrapper, onWhole }: {
  landing: Landing; reveal: Reveal | undefined; wrapper: RefObject<HTMLDivElement | null>; onWhole(whole: boolean): void
}) {
  const flow = useReactFlow()
  const latest = useRef({ flow, content: landing.content, onWhole })
  latest.current = { flow, content: landing.content, onWhole }
  const applied = useRef<Landing | null>(null)
  const revealed = useRef<number | undefined>(undefined)

  useEffect(() => {
    let view: View | undefined
    if (applied.current !== landing) {
      applied.current = landing
      const { move, content, width, height } = landing
      if (move) {
        view = move.kind === "fit" ? move.viewport : keepCorner(flow.getViewport(), move.before, move.after)
        void flow.setViewport(view, { duration: 0 })
        if (move.kind === "keep") onWhole(showsAll(view, content, width, height))
      }
    }
    if (reveal && reveal.seq !== revealed.current) {
      revealed.current = reveal.seq
      if (reveal.box) {
        const { width, height } = sizeOf(wrapper.current)
        const from = view ?? flow.getViewport()
        const whole = keepWhole(from, landing.content, width, height)
        const inside = bringIntoView(whole, reveal.box, width, height)
        const next = showsAll(inside, landing.content, width, height) ? inside : bringIntoView(whole, reveal.box, width, height, MAP_CORNER)
        if (next !== from) {
          void flow.setViewport(next, { duration: 0 })
          onWhole(showsAll(next, landing.content, width, height))
        }
      }
    }
    // `flow` is a new object on every render; only a new landing or a new reveal may move the viewport
  }, [landing, reveal])

  useEffect(() => {
    const element = wrapper.current
    if (!element) return
    let last = sizeOf(element)
    const observer = new ResizeObserver(() => {
      const size = sizeOf(element)
      if (size.width === last.width && size.height === last.height) return
      last = size
      const { flow: now, content, onWhole: decide } = latest.current
      const from = now.getViewport()
      const view = keepWhole(from, content, size.width, size.height)
      if (view !== from) void now.setViewport(view, { duration: 0 })
      decide(showsAll(view, content, size.width, size.height))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [wrapper])
  return null
}

export function Canvas({ model, anchor, focus, reveal, onFirstLayout, onNodeClick, onNodeDoubleClick, onPaneClick }: CanvasProps) {
  const wrapper = useRef<HTMLDivElement>(null)
  const latest = useRef(0)
  const onScreen = useRef<LaidOut | null>(null)       // the layout in the window, whose boxes the anchor is looked up in
  const [laidOut, setLaidOut] = useState<LaidOut | null>(null)
  // `landing.start` is the latest automatic fit, where the window opens at first; `landing.move` is null for the first
  // layout and moves the viewport for every later one
  const [landing, setLanding] = useState<Landing | null>(null)
  // The map is shown when the view the canvas has after a layout does not show the whole graph. Moving the view by
  // hand changes nothing until the next layout.
  const [mapShown, setMapShown] = useState(false)
  const [failed, setFailed] = useState(false)

  const layoutKey = useMemo(() => keyOf(model), [model])
  useEffect(() => {
    const request = ++latest.current
    const requested = model, key = layoutKey, anchored = anchor, focused = focus
    layoutCanvasWithRoutes(requested).then(
      (layout) => {
        if (request !== latest.current) return
        const next: LaidOut = { key, model: requested, layout }
        const content = contentBox(requested, layout)
        const width = wrapper.current?.clientWidth ?? 0, height = wrapper.current?.clientHeight ?? 0
        const automatic = readableFit(content, width, height, focused && boxAround(requested, layout.boxes, focused))
        const following = moveFor(onScreen.current, next, anchored, automatic.viewport)
        onScreen.current = next
        setFailed(false)
        setLaidOut(next)
        setLanding({ move: following, start: automatic.viewport, content, width, height })
        // an automatic fit says whether it shows the whole graph; a view that keeps a corner is judged once it is placed
        if (following?.kind !== "keep") setMapShown(!automatic.whole)
      },
      () => { if (request === latest.current) setFailed(true) },
    )
    // only layoutKey: a new model with the same key (for example other dimming) keeps the layout it has, and the
    // anchor and the focus are the ones of the action that made this key
  }, [layoutKey])

  const pictured = useRef(false)
  useEffect(() => {
    if (laidOut && !pictured.current) {
      pictured.current = true
      onFirstLayout?.()
    }
  }, [laidOut, onFirstLayout])

  const clickNode = useCallback<NodeMouseHandler<FlowNode>>((_, flowNode) => onNodeClick(flowNode.data.node), [onNodeClick])
  const doubleClickNode = useCallback<NodeMouseHandler<FlowNode>>((_, flowNode) => onNodeDoubleClick(flowNode.data.node), [onNodeDoubleClick])

  // The current model on a layout made for its key; while its own layout is on the way, the model that was laid out
  const layout = laidOut?.layout
  const shown = modelToDraw(model, layoutKey, laidOut)
  // A reveal is handled on the layout of the current model only
  const current = laidOut !== null && laidOut.key === layoutKey
  // A layout for the current model is on its way while the picture of an earlier one is on the screen
  const layoutPending = laidOut !== null && !current
  const revealSeq = reveal?.seq, revealIds = reveal?.ids
  const pending = useMemo<Reveal | undefined>(
    () => (revealSeq === undefined || revealIds === undefined || !current || !laidOut
      ? undefined
      : { seq: revealSeq, box: boxAround(laidOut.model, laidOut.layout.boxes, revealIds) }),
    [revealSeq, revealIds, current, laidOut])
  const nodes = useMemo<FlowNode[]>(() => !layout || !shown ? [] : shown.nodes.map((node) => {
    const box = layout.boxes[node.id]
    return {
      id: node.id, type: node.type, data: { node },
      position: { x: box.x, y: box.y }, width: box.width, height: box.height,
      ...("parent" in node && node.parent !== undefined ? { parentId: node.parent } : {}),
      draggable: false, selectable: false, connectable: false, deletable: false,
    }
  }), [layout, shown])
  const edges = useMemo<FlowEdge[]>(() => !layout || !shown ? [] : shown.edges.map((edge) => ({
    id: edge.id, source: edge.source, target: edge.target, type: "routed", data: { points: layout.routes[edge.id] },
    className: `${edge.unsure ? "unsure" : "sure"}${edge.dim ? " dim" : ""}${edge.mark ? " " + edge.mark : ""}`,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    ...(edge.mark ? {
      label: m.ui.changeSign[edge.mark] + (edge.count > 1 ? " " + edge.count : ""),
      ariaLabel: edge.mark === "alert" ? m.ui.cycleLink : m.ui.addedLink,
    } : edge.count > 1 ? { label: String(edge.count) } : {}),
    selectable: false, focusable: false, deletable: false,
  })), [layout, shown])

  return (
    <div className="canvas" ref={wrapper}>
      {layout && landing ? (
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          defaultViewport={landing.start} minZoom={MIN_ZOOM} maxZoom={MAX_ZOOM} defaultMarkerColor={null}
          nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false}
          edgesFocusable={false} deleteKeyCode={null} zoomOnDoubleClick={false} onlyRenderVisibleElements={false}
          // in the default mode React Flow lifts an edge that touches a nested node above its frame, so edges crossed the
          // frame titles; the backing of .frame-title in styles.css relies on the edges staying below the nodes
          zIndexMode="manual" attributionPosition="bottom-left"
          onNodeClick={clickNode} onNodeDoubleClick={doubleClickNode} onPaneClick={onPaneClick}>
          <ViewportFollower landing={landing} reveal={pending} wrapper={wrapper} onWhole={(whole) => setMapShown(!whole)} />
          <Background variant={BackgroundVariant.Lines} gap={24} lineWidth={1} />
          {mapShown && <MiniMap<FlowNode> position="bottom-right" pannable zoomable ariaLabel={m.ui.keyPlan} style={MAP_STYLE}
            nodeClassName={mapClass} nodeBorderRadius={2} maskStrokeWidth={1.5} />}
        </ReactFlow>
      ) : !failed && <p className="notice" role="status">{m.ui.loading}</p>}
      {/* in the page for the whole wait; styles.css keeps it hidden for the first 0.3 s, so a fast layout shows nothing */}
      {layoutPending && !failed && (
        <p className="notice canvas-notice layout-pending" role="status" data-testid="layout-pending">{m.ui.layoutPending}</p>
      )}
      {failed && <p className="notice canvas-notice" role="alert">{m.ui.layoutFailed}</p>}
    </div>
  )
}
