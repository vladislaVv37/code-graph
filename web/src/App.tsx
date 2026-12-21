import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react"
import { baseShort } from "../../src/core/changes/titles.js"
import { buildIndex, type GraphIndex } from "../../src/core/graph/index.js"
import type { SearchHit } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { fetchBases, fetchComparison, fetchGraph, reindex, saveSnapshot } from "./api.js"
import { Canvas } from "./canvas/Canvas.js"
import { rowRequests, type RowTarget } from "./changes/list.js"
import { summaryLines } from "./changes/summary.js"
import { ChangeList } from "./panels/ChangeList.js"
import { ChangesBar } from "./panels/ChangesBar.js"
import { CodePanel } from "./panels/CodePanel.js"
import { Health } from "./panels/Health.js"
import { RemovedPanel } from "./panels/RemovedPanel.js"
import { SearchBox } from "./panels/SearchBox.js"
import { Summary } from "./panels/Summary.js"
import { comparisonDue, noChanges, reduceScreen, shownReport, type Request, type RevealTarget, type ScreenState } from "./screen.js"
import {
  buildCanvas, clickAction, doubleClickAction, entryNodes, hitActions, initialFolders, initialState, selectionLabel,
  type Action, type CanvasNode,
} from "./state.js"

type MoreNode = Extract<CanvasNode, { type: "more" }> & { direction: "up" | "down" | "changes" }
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

/** Typing in a field takes Esc for itself. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

const detail = (error: unknown) => error instanceof Error ? error.message : String(error)

/** The screen: the header, the summary strip, the canvas and the code panel. */
function Screen({ initial }: { initial: GraphIndex }) {
  const [screen, send] = useReducer<ScreenState, GraphIndex, [Request]>(reduceScreen, initial, (ix) => ({
    index: ix, canvas: { ...initialState, expandedFolders: initialFolders(ix) }, anchor: undefined, panel: undefined, reveal: undefined,
    notice: undefined, removed: undefined, changes: noChanges,
  }))
  const { index, canvas: state, changes } = screen
  const report = shownReport(screen)
  const inGit = changes.options.some(option => option.info.kind === "git")
  const lines = useMemo(() => report ? summaryLines(report, inGit, m) : [], [report, inGit])
  const model = useMemo(() => buildCanvas(index, state, undefined, report), [index, state, report])
  const label = useMemo(() => selectionLabel(index, state.selection, state.hideTests), [index, state.selection, state.hideTests])
  const beamLabel = useMemo(
    () => (state.view === "beam" ? selectionLabel(index, state.beamTargets, state.hideTests) : ""),
    [index, state.view, state.beamTargets, state.hideTests])
  const searchField = useRef<HTMLInputElement>(null)
  // Buttons in the corner keep the next page within reach in a layout wider than the window.
  const moreNodes = useMemo(
    () => model.nodes.filter((n): n is MoreNode => n.type === "more" && n.direction !== "file"), [model])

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

  // Each click needs the picture on the screen. The list itself can stay the same across canvas updates.
  const picture = useRef({ screen, model })
  useLayoutEffect(() => { picture.current = { screen, model } }, [screen, model])
  const onRow = useCallback((target: RowTarget) => {
    const { screen, model } = picture.current
    for (const request of rowRequests(screen, model, target)) send(request)
  }, [])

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
        (error: unknown) => setRefreshError(detail(error)))
      .finally(() => { running.current = false; setRefreshing(false) })
  }, [])

  const pictured = useCallback(() => send({ type: "pictured" }), [])
  const [saved, setSaved] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const snapshot = () => {
    if (saving) return
    setSaving(true)
    setSaveError(undefined)
    saveSnapshot().then(({ name, id }) => {
      send({ type: "notify", text: m.ui.snapshotSaved(name) })
      setSaved(id)
    }, (error: unknown) => setSaveError(detail(error))).finally(() => setSaving(false))
  }

  // Let the browser load the picture before a comparison can occupy the server. A failed list still leaves
  // the button available for a manual comparison.
  const graph = index.graph.generatedAt
  const [listed, setListed] = useState<string>()
  const [basesError, setBasesError] = useState<string>()
  useEffect(() => {
    if (!changes.pictured) return
    let live = true
    setBasesError(undefined)
    fetchBases().then(
      answer => { if (live) send({ type: "bases", answer }) },
      (error: unknown) => { if (live) setBasesError(detail(error)) },
    ).finally(() => { if (live) setListed(graph) })
    return () => { live = false }
  }, [changes.pictured, graph, saved])

  const due = comparisonDue(screen) !== null
  const empty = state.view !== "changes" || model.totalNodes > 0 ? undefined
    : due || changes.status === "loading" ? m.ui.comparing
    : !report?.base ? undefined
    : state.hideTests && report.nodes.some(n => n.status !== "moved" && n.status !== "removed") ? m.ui.changesHidden
    : m.ui.noChangesSince(baseShort(report.base, m))
  useEffect(() => {
    if (due && listed === graph) send({ type: "comparing" })
  }, [due, listed, graph])
  // Only a request for the current graph and picker value may succeed or fail, even if the picker changes
  // back to its original value before the first request finishes.
  useEffect(() => {
    if (changes.status !== "loading") return
    let live = true
    fetchComparison(graph, changes.pinned).then(
      ({ report, updated }) => {
        if (!live) return
        if (updated) send({ type: "reindexed", index: buildIndex(updated) })
        send({ type: "compared", report })
      },
      (error: unknown) => { if (live) send({ type: "compareFailed", graph, error: detail(error) }) },
    )
    return () => { live = false }
  }, [changes.status, changes.pinned, graph])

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
          {state.view === "overview" ? (
            <span className="crumb" data-testid="crumb-overview" aria-current="page">{m.ui.overview}</span>
          ) : (
            <button type="button" className="crumb" data-testid="crumb-overview" onClick={() => dispatch({ type: "overview" })}>
              {m.ui.overview}
            </button>
          )}
          {report?.base && (
            <>
              <span className="crumb-separator" aria-hidden="true">›</span>
              {state.view === "changes"
                ? <span className="crumb" data-testid="crumb-changes" aria-current="page">{m.ui.changes}</span>
                : <button type="button" className="crumb" data-testid="crumb-changes" onClick={() => dispatch({ type: "changes" })}>
                    {m.ui.changes}
                  </button>}
            </>
          )}
          {state.view === "beam" && (
            <>
              <span className="crumb-separator" aria-hidden="true">›</span>
              <span className="crumb crumb-beam" data-testid="crumb-beam" aria-current="page" title={m.ui.beamOf(beamLabel)}>
                {m.ui.beamOf(beamLabel)}
              </span>
            </>
          )}
        </nav>
        <span className="node-count" data-testid="node-count">{m.ui.nodesOnCanvas(model.totalNodes)}</span>
        <ChangesBar changes={changes} saving={saving} onToggle={() => send({ type: "toggleChanges" })}
          onPick={id => send({ type: "pickBase", id })} onSnapshot={snapshot} />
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
          : report ? (
            <div className="summary" data-testid="change-summary">
              <div className="summary-lines">
                {lines.map(line => <p key={line} className="summary-line" title={line}>{line}</p>)}
              </div>
            </div>
          ) : <p className="hint">{m.ui.hint}</p>}
      </section>
      <main className="workspace">
        {report && <ChangeList report={report} index={index} inGit={inGit} onRow={onRow} />}
        <Canvas model={model} anchor={screen.anchor} focus={state.view === "beam" ? state.beamTargets : undefined} reveal={screen.reveal}
          onFirstLayout={pictured} onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} onPaneClick={onPaneClick} />
        {/* the lines over the canvas, one under another, and under them the "more" buttons of a beam; no box over the
            canvas when there is none. A button has no anchor: the node it stands for may be outside the window */}
        {(refreshError !== undefined || screen.notice !== undefined || moreNodes.length > 0 ||
          changes.status === "failed" || saveError !== undefined || basesError !== undefined || empty !== undefined) && (
          <div className="workspace-alerts">
            {refreshError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.refreshFailed(refreshError)}</p>}
            {basesError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.basesFailed(basesError)}</p>}
            {saveError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.snapshotFailed(saveError)}</p>}
            {changes.status === "failed" && <p className="notice workspace-alert" role="alert">{m.ui.compareFailed(changes.error!)}</p>}
            {screen.notice !== undefined && <p className="notice workspace-alert" role="status" data-testid="notice">{screen.notice}</p>}
            {empty !== undefined && <p className="notice workspace-alert" role="status" data-testid="changes-empty">{empty}</p>}
            {moreNodes.length > 0 && (
              <div className="more-buttons" role="group" aria-label={state.view === "changes" ? m.ui.moreChangesButton : m.ui.moreButtons}>
                {moreNodes.map((node) => (
                  <button key={node.id} type="button" className="button more-button" data-testid={`more-${node.direction}-button`}
                    onClick={() => dispatch({ type: "more", direction: node.direction })}>
                    {node.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {screen.removed !== undefined && report?.nodes.some(n => n.status === "removed" && n.id === screen.removed) && (
          <RemovedPanel report={report} index={index} id={screen.removed} inGit={inGit} onClose={closePanel} onSelect={onSelectInPanel} />
        )}
        {screen.panel !== undefined && (
          <CodePanel index={index} id={screen.panel} refreshing={refreshing} onRefresh={refresh} onClose={closePanel}
            onSelect={onSelectInPanel} changes={report ? { report, inGit } : undefined} />
        )}
      </main>
    </div>
  )
}
