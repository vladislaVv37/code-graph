import { earlierPlace, nodeTitle } from "../../../src/core/changes/titles.js"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { BaseInfo, ChangeReport, GraphEdge, NodeChange } from "../../../src/core/model.js"
import { messages, type Messages } from "../../../src/i18n/index.js"

export interface CallRow { id: string; name: string; file: string; gone: boolean }   // gone: not in the current graph, so not clickable
export interface WhatChanged {
  status: "changed" | "rewired" | "moved"
  movedFrom?: string                                        // earlierPlace (Task 19), when the earlier id is another one
  calls: { added: CallRow[]; removed: CallRow[] }           // sure links of kind call or ref going out of this node
  signature?: { before: string; after: string }             // only when it differs
  doc?: { before: string | undefined; after: string | undefined }   // only when it differs
  lines?: { before: [start: number, end: number]; after: [start: number, end: number] }   // for "changed"
  bodyOnly: boolean                                         // changed, and the signature, the description and the calls are the same
}
export type NoLines = "snapshot" | "session" | "file" | "too-long" | "failed"

const sureCall = (edge: GraphEdge) => edge.certainty === "sure" && (edge.kind === "call" || edge.kind === "ref")

/** A removed end can share its id with a different, current node. The flags say which graph to use. */
function rowsOf(report: ChangeReport, index: GraphIndex) {
  const earlier = new Map<string, NodeChange["node"]>()
  for (const change of report.nodes) if (change.status === "removed") earlier.set(change.id, change.node)
  return (id: string, gone = false): CallRow => {
    const node = gone ? earlier.get(id) : index.nodeById.get(id)
    if (node) return { id, name: nodeTitle(node, messages), file: node.file, gone }
    const cut = id.indexOf("#")
    return { id, name: id.slice(cut + 1) || id, file: cut < 0 ? id : id.slice(0, cut), gone: true }
  }
}

export function whatChanged(report: ChangeReport, index: GraphIndex, id: string): WhatChanged | null {
  const current = index.nodeById.get(id)
  const change = report.nodes.find(c => c.id === id && c.status !== "removed")
  if (!current || !change || change.status === "added" || change.status === "removed") return null
  const row = rowsOf(report, index)
  const calls = {
    added: report.edges.added.filter(e => e.from === id && sureCall(e)).map(e => row(e.to)),
    removed: report.edges.removed.filter(e => !e.fromGone && e.from === id && sureCall(e)).map(e => row(e.to, e.toGone)),
  }
  const what: WhatChanged = { status: change.status, calls, bodyOnly: false }
  if (change.before && change.before !== id) what.movedFrom = earlierPlace(change, current.file)
  const old = change.node
  if (change.status === "changed" && old) {
    what.lines = { before: [old.startLine, old.endLine], after: [current.startLine, current.endLine] }
    if (old.signature !== current.signature) what.signature = { before: old.signature, after: current.signature }
    if (old.doc !== current.doc) what.doc = { before: old.doc, after: current.doc }
    what.bodyOnly = !what.signature && !what.doc && !calls.added.length && !calls.removed.length
  }
  return what
}

/** Why this base has no earlier code, known before the server is asked; null for a commit. */
export function noLinesReason(base: BaseInfo): NoLines | null {
  return base.kind === "git" ? null : base.kind
}

export function noLinesText(reason: NoLines, inGit: boolean, m: Messages, error?: string): string {
  const { noLines, pickCommit } = m.ui
  if (reason === "too-long") return noLines.tooLong
  if (reason === "failed") return noLines.failed(error ?? "")
  return noLines[reason] + (inGit ? " " + pickCommit : "")
}

/** Who called a removed function: the `from` ends of the removed sure links of kind call or ref into it. */
export function callersOfRemoved(report: ChangeReport, index: GraphIndex, id: string): CallRow[] {
  const row = rowsOf(report, index)
  return report.edges.removed.filter(e => e.to === id && e.toGone && sureCall(e)).map(e => row(e.from, e.fromGone))
}
