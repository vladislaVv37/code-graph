// The state of the screen and the requests that change it. A plain module: no React and no DOM, so the tests load it in Node.
import { baseId } from "../../src/core/changes/baseId.js"
import { pairNodes } from "../../src/core/changes/pair.js"
import type { GraphIndex } from "../../src/core/graph/index.js"
import type { BaseOption, BasesAnswer, ChangeReport } from "../../src/core/model.js"
import { messages as m } from "../../src/i18n/index.js"
import { buildCanvas, carryOver, fileStandIn, reduce, standIn, type Action, type CanvasState } from "./state.js"

/** What the canvas is asked to bring into sight: graph nodes of a selection or files of a finding. */
export type RevealTarget = { node: string } | { nodes: string[] } | { file: string } | { files: string[] }

export interface ChangesState {
  pictured: boolean                  // the first layout is on the screen; nothing is asked before it
  wanted: boolean                    // comparisons run: the server said so (BasesAnswer.auto), or the person asked once
  options: BaseOption[]              // what the picker offers
  pinned: string | undefined         // the base id this session compares with; undefined: the server's default
  status: "idle" | "loading" | "ready" | "failed"
  report: ChangeReport | undefined   // the report of the graph on the screen
  on: boolean                        // the button is pressed: marks, list and summary are shown
  error: string | undefined
}

export const noChanges: ChangesState = {
  pictured: false, wanted: false, options: [], pinned: undefined, status: "idle", report: undefined, on: false, error: undefined,
}

export interface ScreenState {
  changes: ChangesState
  index: GraphIndex                      // the graph on the screen; a refresh puts a new one here
  canvas: CanvasState
  anchor: string | undefined             // the canvas node the last action came from, if it came from one (CanvasProps.anchor)
  panel: string | undefined              // the graph node whose code panel is open
  visit?: { step: number; line?: number } // a function can have several visits on one trail
  removed: string | undefined            // the earlier node shown in place of the current code panel
  // The latest request to bring something into sight: the canvas nodes that stand for its target on the canvas as it
  // was when the request was made, none when nothing stood for it there. `seq` grows with every request.
  reveal: { ids: string[]; seq: number } | undefined
  notice: string | undefined             // one line the screen shows until the next request of type "act"
}

export type Request =
  | { type: "act"; action: Action; anchor?: string }   // an action and the id of the canvas node clicked to make it
  | { type: "reindexed"; index: GraphIndex }
  | { type: "openPanel"; id: string; visit?: ScreenState["visit"] }
  | { type: "openRemoved"; id: string }
  | { type: "closePanel" }
  | { type: "escape" }
  | { type: "reveal"; target: RevealTarget }
  | { type: "pictured" } | { type: "bases"; answer: BasesAnswer } | { type: "comparing" }
  | { type: "compared"; report: ChangeReport } | { type: "compareFailed"; graph: string; error: string }
  | { type: "toggleChanges" } | { type: "pickBase"; id: string | undefined } | { type: "notify"; text: string }

export function comparisonDue({ changes }: ScreenState): { base: string | undefined } | null {
  return changes.pictured && changes.wanted && changes.status === "idle" ? { base: changes.pinned } : null
}

export function shownReport({ changes }: ScreenState): ChangeReport | null {
  return changes.on ? changes.report ?? null : null
}

/**
 * A request to bring a target into sight, resolved once, against the canvas the screen has now: a request that the
 * canvas cannot show is dropped for good, so that no later model (another view, the tests shown again) can turn it into
 * a move after an unrelated layout.
 */
function revealed(screen: ScreenState, target: RevealTarget): ScreenState {
  // The ordered trail scrolls natively. A new search for the same entry resets its scroll and page.
  if (screen.canvas.view === "trail") return { ...screen, reveal: { ids: [], seq: (screen.reveal?.seq ?? 0) + 1 } }
  const model = buildCanvas(screen.index, screen.canvas, undefined, shownReport(screen))
  const found = "file" in target ? [fileStandIn(model, target.file)]
    : "files" in target ? target.files.map(path => fileStandIn(model, path))
    : ("node" in target ? [target.node] : target.nodes).map((id) => standIn(screen.index, model, id))
  const ids = [...new Set(found.filter((id) => id !== undefined))]
  return { ...screen, reveal: { ids, seq: (screen.reveal?.seq ?? 0) + 1 } }
}

function act(screen: ScreenState, action: Action, anchor: string | undefined): ScreenState {
  const canvas = reduce(screen.canvas, action)
  if (action.type === "showActivity") {
    return { ...screen, canvas, changes: { ...screen.changes, on: false }, panel: undefined, visit: undefined,
      anchor: undefined, removed: undefined }
  }
  if (action.type === "showTrail" || (screen.canvas.view === "trail" && canvas !== screen.canvas)) {
    return { ...screen, canvas, anchor: undefined, panel: undefined, visit: undefined, removed: undefined }
  }
  return canvas === screen.canvas && anchor === screen.anchor ? screen : { ...screen, canvas, anchor }
}

export function reduceScreen(screen: ScreenState, request: Request): ScreenState {
  const { changes } = screen
  const update = (fields: Partial<ChangesState>): ScreenState => ({ ...screen, changes: { ...changes, ...fields } })
  switch (request.type) {
    case "pictured": return update({ pictured: true })
    case "bases": return update({ options: request.answer.options, wanted: changes.wanted || request.answer.auto })
    case "comparing": return update({ status: "loading", error: undefined })
    case "compared": {
      const { report } = request
      const pinned = report.base ? baseId(report.base) : undefined
      if (report.graph !== screen.index.graph.generatedAt || (changes.pinned && pinned !== changes.pinned)) return screen
      return update({ status: "ready", report, pinned, error: undefined })
    }
    case "compareFailed": return request.graph !== screen.index.graph.generatedAt
      ? screen : update({ status: "failed", error: request.error })
    case "pickBase": return { ...update({ pinned: request.id, report: undefined, status: "idle", wanted: true, error: undefined }),
      removed: undefined }
    case "toggleChanges":
      if (!changes.wanted) return update({ wanted: true })
      if (changes.status === "failed") return update({ status: "idle", error: undefined })
      if (changes.status === "ready") {
        const next = { ...update({ on: !changes.on }), removed: undefined }
        if (!changes.on && changes.report?.base) return act(next, { type: "changes" }, undefined)
        if (changes.on && screen.canvas.view === "changes") return act(next, { type: "overview" }, undefined)
        return next
      }
      return screen
    case "notify": return { ...screen, notice: request.text }
    // the notice was about the refresh before: any action of the person ends it, also one that changes nothing
    case "act": {
      const next = act(screen, request.action, request.anchor)
      return next.notice === undefined ? next : { ...next, notice: undefined }
    }
    // not an action on a canvas node: no anchor, so a new layout is fitted. The canvas and the panel follow the
    // pairing of the two graphs, not the ids; a panel whose node is gone closes, and one whose pair was made by order
    // alone closes with the notice, as a selection does
    case "reindexed": {
      const { index } = request
      const pairing = pairNodes(screen.index.graph, index.graph)
      const { state: canvas, lost } = carryOver(screen.canvas, pairing, index)
      const pair = screen.panel === undefined ? undefined : pairing.after(screen.panel)
      // Step numbers and call lines belong to one graph, and must not mark a different call after refresh.
      const panel = !screen.visit && pair !== undefined && !pair.ambiguous ? pair.after : undefined
      const notice = lost && screen.canvas.view === "trail" ? m.trail.lost
        : lost > 0 || pair?.ambiguous ? m.ui.selectionLost : screen.notice
      return { ...screen, index, canvas, anchor: undefined, panel, visit: undefined, notice, removed: undefined,
        changes: { ...changes, report: undefined, status: "idle", error: undefined } }
    }
    case "openPanel": {
      const next = { ...screen, panel: request.id, removed: undefined, visit: request.visit }
      return request.visit ? next : revealed(next, { node: request.id })
    }
    case "openRemoved": return { ...screen, panel: undefined, removed: request.id }
    case "closePanel":
    case "escape":
      if (screen.panel !== undefined || screen.removed !== undefined) return { ...screen, panel: undefined, visit: undefined, removed: undefined }
      return request.type === "escape" ? act(screen, { type: "clear" }, undefined) : screen
    case "reveal": return revealed(screen, request.target)
  }
}
