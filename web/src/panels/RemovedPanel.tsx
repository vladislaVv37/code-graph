import { useMemo } from "react"
import { baseId } from "../../../src/core/changes/baseId.js"
import { nodeTitle } from "../../../src/core/changes/titles.js"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { ChangeReport, NodeSource } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { callersOfRemoved } from "../changes/whatChanged.js"
import { SourceCode, useSource } from "./CodePanel.js"
import { CallList } from "./WhatChanged.js"

export type RemovedCode = { status: "loading" } | { status: "ready"; source: NodeSource } | { status: "none"; text: string }

interface Props {
  report: ChangeReport
  index: GraphIndex
  id: string
  onClose(): void
  onSelect(id: string): void
}

export function RemovedView({ report, index, id, code, onClose, onSelect }: Props & { code: RemovedCode }) {
  const node = report.nodes.find(c => c.status === "removed" && c.id === id)?.node
  const callers = useMemo(() => callersOfRemoved(report, index, id), [report, index, id])
  if (!node) return null
  const title = nodeTitle(node, m)
  return (
    <aside className="code-panel" data-testid="removed-panel" aria-label={m.ui.codeOf(title)}>
      <header className="panel-head">
        <h2 className="panel-name" title={title}>{title}</h2>
        <button type="button" className="button panel-close" aria-label={m.ui.closePanel} title={m.ui.closePanel} onClick={onClose}>✕</button>
      </header>
      <p className="panel-place path">{m.ui.removedFrom(node.file, node.startLine, node.endLine)}</p>
      <p className="panel-signature">{node.signature}</p>
      {node.doc && <p className="panel-doc">{node.doc}</p>}
      <CallList title={m.ui.calledBy} rows={callers} testId="called-by" onSelect={onSelect} />
      {code.status === "ready" && <SourceCode source={code.source} />}
      {code.status === "loading" && <p className="panel-note" role="status">{m.ui.loadingCode}</p>}
      {code.status === "none" && <p className="panel-note" role={report.base?.kind === "git" ? "alert" : undefined}>{code.text}</p>}
    </aside>
  )
}

export function RemovedPanel(props: Props & { inGit: boolean }) {
  const { base } = props.report
  const commit = base?.kind === "git" ? baseId(base) : null
  const answer = useSource(props.index, props.id, commit)
  const code: RemovedCode = !commit ? { status: "none", text: m.ui.removedNoCode }
    : answer.status === "failed" ? { status: "none", text: m.ui.noLines.failed(answer.message) } : answer
  return <RemovedView {...props} code={code} />
}
