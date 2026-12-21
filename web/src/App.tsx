import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react"
import { baseShort } from "../../src/core/changes/titles.js"
import { buildIndex, type GraphIndex } from "../../src/core/graph/index.js"
import type { ActivityEntry, SearchHit } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { ActivityFeed, AgentButton, AgentSummary } from "./agent/ActivityFeed.js"
import { argumentOf } from "./agent/model.js"
import { useActivity } from "./agent/useActivity.js"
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
  beamFits, buildCanvas, clickAction, doubleClickAction, entryNodes, entryOf, hitActions, initialFolders, initialState, selectionLabel,
  type Action, type CanvasNode,
} from "./state.js"
import { buildWalk } from "./trail/model.js"
import { TrailStrip, ViewSwitch } from "./trail/TrailStrip.js"
import { TrailWorkspace } from "./trail/TrailWorkspace.js"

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
  const syntax = index.graph.stats.syntaxErrors?.[0]
  const project = index.graph.root.split(/[\\/]/).filter(Boolean).at(-1) ?? index.graph.root
  useEffect(() => { document.title = `${project} · ${m.ui.appTitle}` }, [project])
  const inCurrentBeam = state.view === "beam" && state.beamTargets.length === state.selection.length
    && state.selection.every(id => state.beamTargets.includes(id))
  const report = shownReport(screen)
  const inGit = changes.options.some(option => option.info.kind === "git")
  const lines = useMemo(() => report ? summaryLines(report, inGit, m) : [], [report, inGit])
  const model = useMemo(() => buildCanvas(index, state, undefined, report), [index, state, report])
  const walk = useMemo(() => state.view === "trail" ? buildWalk(index, state) : null, [index, state])
  const entry = state.entryPoint ? entryOf(index, state.entryPoint) : undefined
  const targets = state.selection.length ? state.selection : state.beamTargets
  const subject = walk || inCurrentBeam || !state.selection.length ? entry : undefined
  const destination = state.pathTo && selectionLabel(index, state.pathTo, state.hideTests)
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
  const showActivity = useCallback((entry: ActivityEntry, page?: number) => {
    dispatch({ type: "showActivity", entry, page })
    send({ type: "reveal", target: { nodes: entry.targets } })
  }, [dispatch])
  const feed = useActivity(index.graph.generatedAt, showActivity)
  const onNodeClick = useCallback((node: CanvasNode) => {
    const action = clickAction(index, node, state.hideTests)
    if (action?.type === "select" && model.slice) action.ids = action.ids.filter(id => model.slice!.ids.includes(id))
    if (action) dispatch(action, node.id)
  }, [index, state.hideTests, dispatch, model.slice])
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
    dispatch(state.view === "trail" || state.view === "agent" ? { type: "showBeam", targets: [id] } : { type: "select", ids: [id] })
    send({ type: "reveal", target: { node: id } })
  }, [dispatch, state.view])
  const closePanel = useCallback(() => send({ type: "closePanel" }), [])
  const onSureOnly = (on: boolean) => dispatch({ type: "setIncludeUnsure", value: !on })
  const backToBeam = () => {
    if (!state.pathTo) return
    if (beamFits({ targets: state.pathTo })) dispatch({ type: "showBeam", targets: state.pathTo })
    else {
      dispatch({ type: "overview" })
      dispatch({ type: "select", ids: state.pathTo })
    }
  }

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
  useEffect(() => { if (walk && !changes.pictured) pictured() }, [walk, changes.pictured, pictured])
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
      <header className={targets.length ? "header with-modes" : "header"}>
        <div className="identity">
          <h1 className="project-name" title={project}>{project}</h1>
          <span className="node-count" data-testid="node-count">{walk ? m.trail.total(walk.steps.length) : m.ui.nodesOnCanvas(model.totalNodes)}</span>
        </div>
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
              <span className="crumb crumb-beam" data-testid="crumb-beam" aria-current="page" title={m.ui.beamOf(entry?.label ?? beamLabel)}>
                {m.ui.beamOf(entry?.label ?? beamLabel)}
              </span>
            </>
          )}
          {state.activity && (
            <>
              <span className="crumb-separator" aria-hidden="true">›</span>
              <span className="crumb crumb-beam" data-testid="crumb-agent" aria-current="page" title={argumentOf(state.activity)}>
                {m.agent.title} · {state.activity.tool} {argumentOf(state.activity)}
              </span>
            </>
          )}
          {walk && (
            <>
              <span className="crumb-separator" aria-hidden="true">›</span>
              <span className="crumb crumb-beam" data-testid="crumb-trail" aria-current="page"
                title={entry ? `${entry.label} · ${entry.file}:${entry.line}` : label}>
                {entry?.label ?? label}{destination && ` → ${destination}`}
              </span>
            </>
          )}
        </nav>
        {targets.length > 0 && <ViewSwitch targets={targets} entryPoint={subject?.id}
          beam={inCurrentBeam || (state.view === "beam" && !state.selection.length)} trail={!!walk && !walk.path} dispatch={dispatch} />}
        <ChangesBar changes={changes} saving={saving} onToggle={() => { feed.dismiss(); send({ type: "toggleChanges" }) }}
          onPick={id => send({ type: "pickBase", id })} onSnapshot={snapshot} />
        <div className="header-actions">
          {!walk && !model.slice && <button type="button" className="button" data-testid="btn-collapse-all"
            onClick={() => dispatch({ type: "collapseAll", folders: initialFolders(index) })}>
            {m.ui.collapseAll}
          </button>}
          <button type="button" className="button" data-testid="toggle-tests" aria-pressed={state.hideTests}
            onClick={() => dispatch({ type: "setHideTests", value: !state.hideTests })}>
            {m.ui.hideTests}
          </button>
          <AgentButton feed={feed} />
          <button type="button" className="button" data-testid="btn-refresh" disabled={refreshing} onClick={refresh}>
            {m.ui.refresh}
          </button>
          <Health stats={index.graph.stats} skipped={index.graph.skipped} projectRoot={index.graph.root} />
        </div>
      </header>
      <section data-testid="strip" aria-live="polite">
        {syntax && <p className="syntax-warning" role="alert">
          {m.diagnostics.incomplete(`${m.diagnostics.syntax} · ${syntax.file}:${syntax.line}:${syntax.column}`, false)}
        </p>}
        <div className="strip">
          {model.slice ? <AgentSummary slice={model.slice} feed={feed} />
            : walk ? <TrailStrip walk={walk} destination={destination} back={backToBeam}
              sureOnly={!state.includeUnsure} onSureOnly={onSureOnly} />
            : model.radius
            ? <Summary label={label} radius={model.radius} sureOnly={!state.includeUnsure} currentBeam={inCurrentBeam}
                onSureOnly={onSureOnly}
                paths={state.view === "beam" ? { index, show: start => dispatch({
                  type: "showTrail", entryPoint: start.id, targets: start.nodes, pathTo: state.selection,
                }) } : undefined}
                onBeam={() => dispatch({ type: "showBeam", targets: state.selection })} />
            : report ? (
              <div className="summary" data-testid="change-summary">
                <div className="summary-lines">
                  {lines.map(line => <p key={line} className="summary-line" title={line}>{line}</p>)}
                </div>
              </div>
            ) : <p className="hint">{m.ui.hint}</p>}
        </div>
        {(moreNodes.length > 0 || model.compact !== undefined) && (
          <div className="more-buttons" role="group" aria-label={state.view === "changes" ? m.ui.moreChangesButton : m.ui.moreButtons}>
            {model.compact !== undefined && (
              <button type="button" className="button more-button" data-testid="compact-beam" aria-pressed={model.compact}
                title={m.ui.compactHint} aria-description={m.ui.compactHint}
                onClick={() => dispatch({ type: "setCompact", value: !model.compact })}>
                {m.ui.compactBeam}
              </button>
            )}
            {moreNodes.map((node) => (
              <button key={node.id} type="button" className="button more-button" data-testid={`more-${node.direction}-button`}
                onClick={() => dispatch({ type: "more", direction: node.direction })}>
                {node.label}
              </button>
            ))}
          </div>
        )}
      </section>
      <main className="workspace">
        {feed.open ? <ActivityFeed feed={feed} current={state.activity} />
          : report && !walk && <ChangeList report={report} index={index} inGit={inGit} onRow={onRow} />}
        {walk ? <TrailWorkspace key={JSON.stringify([graph, screen.reveal?.seq, state.includeUnsure, state.hideTests, !!walk.path])}
          walk={walk} index={index} entry={entry} active={screen.visit?.step} closePanel={closePanel}
          onStep={(id, step, line) => send({ type: "openPanel", id, visit: { step, line } })} />
          : <Canvas model={model} anchor={screen.anchor} focus={state.view === "beam" ? state.beamTargets : state.activity?.targets} reveal={screen.reveal}
              onFirstLayout={pictured} onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick} onPaneClick={onPaneClick} />}
        {(refreshError !== undefined || screen.notice !== undefined ||
          changes.status === "failed" || saveError !== undefined || basesError !== undefined || empty !== undefined) && (
          <div className="workspace-alerts">
            {refreshError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.refreshFailed(refreshError)}</p>}
            {basesError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.basesFailed(basesError)}</p>}
            {saveError !== undefined && <p className="notice workspace-alert" role="alert">{m.ui.snapshotFailed(saveError)}</p>}
            {changes.status === "failed" && <p className="notice workspace-alert" role="alert">{m.ui.compareFailed(changes.error!)}</p>}
            {screen.notice !== undefined && <p className="notice workspace-alert" role="status" data-testid="notice">{screen.notice}</p>}
            {empty !== undefined && <p className="notice workspace-alert" role="status" data-testid="changes-empty">{empty}</p>}
          </div>
        )}
        {screen.removed !== undefined && report?.nodes.some(n => n.status === "removed" && n.id === screen.removed) && (
          <RemovedPanel report={report} index={index} id={screen.removed} inGit={inGit} onClose={closePanel} onSelect={onSelectInPanel} />
        )}
        {screen.panel !== undefined && (
          <CodePanel index={index} id={screen.panel} visit={screen.visit} refreshing={refreshing} onRefresh={refresh} onClose={closePanel}
            onSelect={onSelectInPanel} changes={report ? { report, inGit } : undefined} />
        )}
      </main>
    </div>
  )
}
