import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { buildIndex, type GraphIndex } from "../../src/core/graph/index.js"
import type { SearchHit } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { fetchGraph, reindex } from "./api.js"
import { Canvas } from "./canvas/Canvas.js"
import { CodePanel } from "./panels/CodePanel.js"
import { Health } from "./panels/Health.js"
import { SearchBox } from "./panels/SearchBox.js"
import { Summary } from "./panels/Summary.js"
import {
  buildCanvas, clickAction, doubleClickAction, entryNodes, fileStandIn, hitActions, initialFolders, initialState, keepExisting,
  reduce, selectionLabel, standIn, type Action, type CanvasNode, type CanvasState,
} from "./state.js"

type Load = { status: "loading" } | { status: "failed" } | { status: "ready"; index: GraphIndex }

/** Loads the graph from the server and shows the screen once it is there. */
export function App() {
  const [load, setLoad] = useState<Load>({ status: "loading" })
  useEffect(() => {
    let live = true
    fetchGraph().then(
      (graph) => { if (live) setLoad({ status: "ready", index: buildIndex(graph) }) },
      () => { if (live) setLoad({ status: "failed" }) },
    )
    return () => { live = false }
  }, [])

  if (load.status === "ready") return <Screen initial={load.index} />
  return (
    <div className="app">
      <p className="notice" role={load.status === "failed" ? "alert" : "status"}>
        {load.status === "failed" ? m.ui.loadFailed : m.ui.loading}
      </p>
    </div>
  )
}

/** What the canvas is asked to bring into sight: a graph node, several graph nodes (an entry point) or a file. */
type RevealTarget = { node: string } | { nodes: string[] } | { file: string }

interface ScreenState {
  index: GraphIndex                      // the graph on the screen; a refresh puts a new one here
  canvas: CanvasState
  anchor: string | undefined             // the canvas node the last action came from, if it came from one (CanvasProps.anchor)
  panel: string | undefined              // the graph node whose code panel is open
  // The latest request to bring something into sight: the canvas nodes that stand for its target on the canvas as it
  // was when the request was made, none when nothing stood for it there. `seq` grows with every request.
  reveal: { ids: string[]; seq: number } | undefined
}

type Request =
  | { type: "act"; action: Action; anchor?: string }   // an action and the id of the canvas node clicked to make it
  | { type: "reindexed"; index: GraphIndex }
  | { type: "openPanel"; id: string }
  | { type: "closePanel" }
  | { type: "escape" }
  | { type: "reveal"; target: RevealTarget }

/**
 * A request to bring a target into sight, resolved once, against the canvas the screen has now: a request that the
 * canvas cannot show is dropped for good, so that no later model (another view, the tests shown again) can turn it into
 * a move after an unrelated layout.
 */
function revealed(screen: ScreenState, target: RevealTarget): ScreenState {
  const model = buildCanvas(screen.index, screen.canvas)
  const found = "file" in target ? [fileStandIn(model, target.file)]
    : ("node" in target ? [target.node] : target.nodes).map((id) => standIn(screen.index, model, id))
  const ids = [...new Set(found.filter((id) => id !== undefined))]
  return { ...screen, reveal: { ids, seq: (screen.reveal?.seq ?? 0) + 1 } }
}

function act(screen: ScreenState, action: Action, anchor: string | undefined): ScreenState {
  const canvas = reduce(screen.canvas, action)
  return canvas === screen.canvas && anchor === screen.anchor ? screen : { ...screen, canvas, anchor }
}

function reduceScreen(screen: ScreenState, request: Request): ScreenState {
  switch (request.type) {
    case "act": return act(screen, request.action, request.anchor)
    // not an action on a canvas node: no anchor, so a new layout is fitted; a panel whose node is gone closes
    case "reindexed": {
      const { index } = request
      const panel = screen.panel !== undefined && index.nodeById.has(screen.panel) ? screen.panel : undefined
      return { ...screen, index, canvas: keepExisting(screen.canvas, index), anchor: undefined, panel }
    }
    case "openPanel": return revealed({ ...screen, panel: request.id }, { node: request.id })
    case "closePanel": return screen.panel === undefined ? screen : { ...screen, panel: undefined }
    // Esc closes an open panel first; the next one clears the selection
    case "escape": return screen.panel !== undefined ? { ...screen, panel: undefined } : act(screen, { type: "clear" }, undefined)
    case "reveal": return revealed(screen, request.target)
  }
}

/** Typing in a field takes Esc for itself. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/** The screen: the header, the summary strip, the canvas and the code panel. */
function Screen({ initial }: { initial: GraphIndex }) {
  const [screen, send] = useReducer(reduceScreen, initial, (ix): ScreenState => ({
    index: ix, canvas: { ...initialState, expandedFolders: initialFolders(ix) }, anchor: undefined, panel: undefined, reveal: undefined,
  }))
  const { index, canvas: state } = screen
  const model = useMemo(() => buildCanvas(index, state), [index, state])
  const label = useMemo(() => selectionLabel(index, state.selection, state.hideTests), [index, state.selection, state.hideTests])
  const beamLabel = useMemo(
    () => (state.view === "beam" ? selectionLabel(index, state.beamTargets, state.hideTests) : ""),
    [index, state.view, state.beamTargets, state.hideTests])
  const searchField = useRef<HTMLInputElement>(null)

  // What a person clicked on the canvas stays where it is in the window: the node is the anchor of its action
  const dispatch = useCallback((action: Action, anchor?: string) => send({ type: "act", action, anchor }), [])
  const onNodeClick = useCallback((node: CanvasNode) => {
    const action = clickAction(index, node, state.hideTests)
    if (action) dispatch(action, node.id)
  }, [index, state.hideTests, dispatch])
  const onNodeDoubleClick = useCallback((node: CanvasNode) => {
    if (node.type === "function") return send({ type: "openPanel", id: node.id })
    const action = doubleClickAction(node, state.view)
    if (action) dispatch(action, node.id)
  }, [state.view, dispatch])
  const onPaneClick = useCallback(() => dispatch({ type: "clear" }), [dispatch])
  // A pick brings its target into sight even when it leads to the picture already on the screen, which makes no layout
  // and so no move of its own: the hit was picked because the person could not see it
  const onPick = useCallback((hit: SearchHit) => {
    for (const action of hitActions(index, hit)) dispatch(action)
    const target: RevealTarget = hit.type === "file" ? { file: hit.id }
      : hit.type === "node" ? { node: hit.id }
      : { nodes: entryNodes(index, hit.id) }
    send({ type: "reveal", target })
  }, [index, dispatch])
  const onSelectInPanel = useCallback((id: string) => {
    dispatch({ type: "select", ids: [id] })
    send({ type: "reveal", target: { node: id } })
  }, [dispatch])
  const closePanel = useCallback(() => send({ type: "closePanel" }), [])

  // A new indexing on the server: while it runs the buttons are disabled; a failure leaves the old graph on the screen
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | undefined>(undefined)
  const running = useRef(false)
  const refresh = useCallback(() => {
    if (running.current) return
    running.current = true
    setRefreshing(true)
    setRefreshError(undefined)
    reindex()
      .then((graph) => send({ type: "reindexed", index: buildIndex(graph) }),
        (error: unknown) => setRefreshError(error instanceof Error ? error.message : String(error)))
      .finally(() => { running.current = false; setRefreshing(false) })
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey
      const ctrlK = command && !event.altKey && event.key.toLowerCase() === "k"          // always
      const slash = event.key === "/" && !command && !event.altKey && !isTyping(event.target)   // not while typing in a field
      if (event.key === "Escape" && !isTyping(event.target)) {
        send({ type: "escape" })
      } else if (ctrlK || slash) {
        event.preventDefault()                     // the browser's own use of the key (quick find, a search of the web) stays out
        searchField.current?.focus()
        searchField.current?.select()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <div className="app">
      <header className="header">
        <SearchBox index={index} hideTests={state.hideTests} inputRef={searchField} onPick={onPick} />
        <nav className="crumbs">
          {state.view === "beam" ? (
            <>
              <button type="button" className="crumb" data-testid="crumb-overview" onClick={() => dispatch({ type: "overview" })}>
                {m.ui.overview}
              </button>
              <span className="crumb-separator" aria-hidden="true">›</span>
              <span className="crumb crumb-beam" data-testid="crumb-beam" aria-current="page" title={m.ui.beamOf(beamLabel)}>
                {m.ui.beamOf(beamLabel)}
              </span>
            </>
          ) : (
            <span className="crumb" data-testid="crumb-overview" aria-current="page">{m.ui.overview}</span>
          )}
        </nav>
        <span className="node-count" data-testid="node-count">{m.ui.nodesOnCanvas(model.totalNodes)}</span>
        <div className="header-actions">
          <button type="button" className="button" data-testid="btn-collapse-all"
            onClick={() => dispatch({ type: "collapseAll", folders: initialFolders(index) })}>
            {m.ui.collapseAll}
          </button>
          <button type="button" className="button" data-testid="toggle-tests" aria-pressed={state.hideTests}
            onClick={() => dispatch({ type: "setHideTests", value: !state.hideTests })}>
            {m.ui.hideTests}
          </button>
          <button type="button" className="button" data-testid="btn-refresh" disabled={refreshing} onClick={refresh}>
            {m.ui.refresh}
          </button>
          <Health stats={index.graph.stats} />
        </div>
      </header>
      <section className="strip" data-testid="strip" aria-live="polite">
        {model.radius
          ? <Summary label={label} radius={model.radius} sureOnly={!state.includeUnsure}
              onSureOnly={(on) => dispatch({ type: "setIncludeUnsure", value: !on })}
              onBeam={() => dispatch({ type: "showBeam", targets: state.selection })} />
          : <p className="hint">{m.ui.hint}</p>}
      </section>
      <main className="workspace">
        <Canvas model={model} anchor={screen.anchor} focus={state.view === "beam" ? state.beamTargets : undefined} reveal={screen.reveal}
          onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} onPaneClick={onPaneClick} />
        {refreshError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.refreshFailed(refreshError)}</p>}
        {screen.panel !== undefined && (
          <CodePanel index={index} id={screen.panel} refreshing={refreshing} onRefresh={refresh} onClose={closePanel}
            onSelect={onSelectInPanel} />
        )}
      </main>
    </div>
  )
}
