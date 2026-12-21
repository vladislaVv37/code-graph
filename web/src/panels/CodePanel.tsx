// The code panel: the right column of the workspace that a double click on a function opens. It shows where the node
// is, its signature and doc, its code as it is on disk now, its direct neighbours, its external calls and the calls
// that were not counted.
import hljs from "highlight.js/lib/core"
import javascript from "highlight.js/lib/languages/javascript"
import typescript from "highlight.js/lib/languages/typescript"
import xml from "highlight.js/lib/languages/xml"
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { baseId } from "../../../src/core/changes/baseId.js"
import { lineDiff } from "../../../src/core/changes/lineDiff.js"
import { directImporters, displayName, type GraphIndex } from "../../../src/core/graph/index.js"
import type { ChangeReport, NodeSource } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { fetchEarlierSource, fetchSource } from "../api.js"
import { noLinesReason, whatChanged, type WhatChanged } from "../changes/whatChanged.js"
import { codeLanguage, editorLink, neighbours, notCountedSites, type Neighbour } from "../details.js"
import { CallChanges, WhatChangedView, type LinesAnswer } from "./WhatChanged.js"

// Only what the project's files need: JavaScript and TypeScript, and XML, which both embed for JSX
hljs.registerLanguage("javascript", javascript)
hljs.registerLanguage("typescript", typescript)
hljs.registerLanguage("xml", xml)

export interface CodePanelProps {
  index: GraphIndex                   // the graph on the screen; a new one (after a refresh) asks for the code again
  id: string                          // the graph node whose code is shown
  changes?: { report: ChangeReport; inGit: boolean }
  visit?: { step: number; line?: number }
  refreshing: boolean                 // a refresh is running: its button in the panel is disabled
  onRefresh(): void                   // what btn-refresh does
  onClose(): void
  onSelect(id: string): void          // a name in the lists of callers and callees was clicked
}

/** The answer of the server for the code of the node. */
export type CodeAnswer = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; source: NodeSource }

/** The code as markup: highlight.js escapes the text it is given, so this is the only markup the panel inserts. */
export function SourceCode({ source, line }: { source: NodeSource; line?: number }) {
  const code = useMemo(() => hljs.highlight(source.code, { language: codeLanguage(source.file), ignoreIllegals: true }).value, [source])
  const marker = useRef<HTMLSpanElement>(null)
  const mark = !source.stale && line !== undefined && line >= source.startLine && line <= source.endLine
  useLayoutEffect(() => {
    if (mark) marker.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [source, line, mark])
  // The source uses unwrapped lines. A separate strip keeps multi-line tokens and copy/paste intact.
  return (
    <pre className="code"><span className="source-block">
      {mark && <span ref={marker} className="source-marker" data-testid="trail-line" data-line={line}
        style={{ top: `${line - source.startLine}lh` }} role="mark" aria-label={m.trail.line(line)} />}
      <code className="hljs" dangerouslySetInnerHTML={{ __html: code }} />
    </span></pre>
  )
}

function NeighbourList({ title, list, onSelect }: { title: string; list: Neighbour[]; onSelect(id: string): void }) {
  return (
    <section className="panel-section">
      <h3 className="panel-heading">{title} ({list.length})</h3>
      {list.length > 0 && (
        <ul className="panel-list">
          {list.map((n) => (
            <li key={n.id} className="panel-row">
              <button type="button" className="name-button" title={n.id} onClick={() => onSelect(n.id)}>
                {n.name}{n.unsureOnly && <span title={m.ui.unsureOnly}> ?</span>}
              </button>
              <span className="path">{n.file}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** A current source has no base. A null base skips the request entirely, as for a snapshot. */
export function useSource(index: GraphIndex, id: string, base?: string | null): CodeAnswer {
  const [result, setResult] = useState<{ for: [GraphIndex, string, string | undefined]; answer: CodeAnswer }>()
  useEffect(() => {
    if (base === null) return
    let live = true
    const receive = (answer: CodeAnswer) => { if (live) setResult({ for: [index, id, base], answer }) }
    const request = base === undefined ? fetchSource(id) : fetchEarlierSource(id, base)
    request.then(
      source => receive({ status: "ready", source }),
      (error: unknown) => receive({ status: "failed", message: error instanceof Error ? error.message : String(error) }),
    )
    return () => { live = false }
  }, [index, id, base])
  if (!result || result.for[0] !== index || result.for[1] !== id || result.for[2] !== base) return { status: "loading" }
  return result.answer
}

type ViewProps = CodePanelProps & { answer: CodeAnswer }

function ChangedTabs({ index, id, answer, changes, onSelect, what, children, visit }: ViewProps & {
  changes: NonNullable<CodePanelProps["changes"]>; what: WhatChanged; children: ReactNode
}) {
  const [active, setActive] = useState<"code" | "changes">(visit ? "code" : "changes")
  const prefix = useId()
  const { report, inGit } = changes
  const base = report.base!
  const reason = noLinesReason(base)
  const before = report.nodes.find(c => c.status === "changed" && c.id === id)?.before ?? id
  const earlier = useSource(index, before, reason ? null : baseId(base))
  // Keep the answer when switching tabs, and never compare texts from two different selections.
  const lines = useMemo<LinesAnswer>(() => {
    if (reason) return { status: "none", reason }
    if (earlier.status === "failed") return { status: "none", reason: "failed", error: earlier.message }
    if (earlier.status !== "ready" || answer.status !== "ready") return { status: "loading" }
    const rows = lineDiff(earlier.source.code, answer.source.code)
    return rows ? { status: "ready", rows, beforeStart: earlier.source.startLine, afterStart: answer.source.startLine }
      : { status: "none", reason: "too-long" }
  }, [reason, earlier, answer])

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return
    event.preventDefault()
    const next = key === "Home" ? 0 : key === "End" ? 1 : active === "code" ? 1 : 0
    const tab = event.currentTarget.querySelectorAll("button")[next]
    tab.focus()
    tab.click()
  }
  return (
    <>
      <div className="panel-tabs" role="tablist" aria-label={m.ui.codeOf(displayName(index.nodeById.get(id)!))} onKeyDown={move}>
        {(["code", "changes"] as const).map(key => (
          <button key={key} type="button" role="tab" id={prefix + key} data-testid={`tab-${key}`}
            aria-selected={active === key} tabIndex={active === key ? 0 : -1} onClick={() => setActive(key)}>
            {key === "code" ? m.ui.tabCode : m.ui.tabChanges}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-labelledby={prefix + "code"} hidden={active !== "code"}>{active === "code" && children}</div>
      <div role="tabpanel" aria-labelledby={prefix + "changes"} hidden={active !== "changes"} tabIndex={active === "changes" ? 0 : -1}>
        {active === "changes" && (answer.status === "failed" && !reason
          ? <p className="panel-note" role="alert">{m.ui.codeFailed(answer.message)}</p>
          : <WhatChangedView what={what} inGit={inGit} lines={lines} onSelect={onSelect} />)}
      </div>
    </>
  )
}

function CodeBody({ index, id, answer, onSelect, what, visit }: ViewProps & { what: WhatChanged | null }) {
  const node = index.nodeById.get(id)!
  const near = useMemo(() => neighbours(index, id), [index, id])
  const sites = useMemo(() => notCountedSites(index, id), [index, id])
  const imports = useMemo(() => directImporters(index, [id]), [index, id])
  const readers = near.callers.filter(n => n.readsData)
  const sources = near.callees.filter(n => n.readsData)
  return (
    <>
      <p className="panel-signature">{node.signature}</p>
      {node.doc && <p className="panel-doc">{node.doc}</p>}
      <a className="panel-link" href={editorLink(index.graph.root, node.file, node.startLine)}>{m.ui.openInEditor}</a>

      {answer.status === "ready" && <SourceCode source={answer.source} line={visit?.line} />}
      {answer.status === "loading" && <p className="panel-note" role="status">{m.ui.loadingCode}</p>}
      {answer.status === "failed" && <p className="panel-note" role="alert">{m.ui.codeFailed(answer.message)}</p>}

      {what?.status === "rewired" && <CallChanges calls={what.calls} onSelect={onSelect} />}
      <NeighbourList title={m.callersTitle} list={near.callers.filter(n => !n.readsData)} onSelect={onSelect} />
      <NeighbourList title={m.calleesTitle} list={near.callees.filter(n => !n.readsData)} onSelect={onSelect} />
      {readers.length > 0 && <NeighbourList title={m.diagnostics.readers} list={readers} onSelect={onSelect} />}
      {sources.length > 0 && <NeighbourList title={m.diagnostics.dataSources} list={sources} onSelect={onSelect} />}
      {imports.length > 0 && (
        <section className="panel-section">
          <h3 className="panel-heading">{m.diagnostics.importSites} ({imports.length})</h3>
          <ul className="panel-list">
            {imports.map((site, at) => (
              <li key={at} className="panel-row">
                <button type="button" className="name-button" onClick={() => onSelect(site.from + "#<module>")}>
                  {site.from}:{site.line}{site.typeOnly && ` (${m.diagnostics.typeOnly})`}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {node.externalCalls.length > 0 && (
        <section className="panel-section">
          <h3 className="panel-heading">{m.externalCallsTitle}</h3>
          <ul className="panel-list">
            {node.externalCalls.map((call) => (
              <li key={`${call.module}\u0000${call.name}`} className="panel-row">
                <span className="path external-module">{call.module}</span>
                <span className="code-name">{call.name}</span>
                {call.count > 1 && <span className="panel-count">{m.ui.callCount(call.count)}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {sites.length > 0 && (
        <section className="panel-section">
          <h3 className="panel-heading">{m.notCounted(sites.length)}</h3>
          <ul className="panel-list">
            {sites.map((site, at) => <li key={at} className="panel-row path">{site.file}:{site.line}</li>)}
          </ul>
        </section>
      )}
    </>
  )
}

/** What the panel draws for an answer. The comparison is scoped to the report shown on the canvas. */
export function CodeView(props: ViewProps) {
  const { index, id, answer, refreshing, onRefresh, onClose, changes } = props
  const node = index.nodeById.get(id)
  const report = changes?.report
  const what = useMemo(() => report?.base ? whatChanged(report, index, id) : null, [report, index, id])
  if (!node) return null
  const title = displayName(node)
  const body = <CodeBody {...props} what={what} />
  const source = answer.status === "ready" ? answer.source : undefined
  return (
    <aside className="code-panel" data-testid="code-panel" data-trail={!!props.visit} aria-label={m.ui.codeOf(title)}>
      <header className="panel-head">
        <h2 className="panel-name" title={title}>{title}</h2>
        {source && !source.stale && props.visit?.line && <span className="trail-place">{m.trail.line(props.visit.line)}</span>}
        <button type="button" className="button panel-close" aria-label={m.ui.closePanel} title={m.ui.closePanel} onClick={onClose}>✕</button>
      </header>
      <p className="panel-place path">{source ? `${source.file}:${source.startLine}-${source.endLine}` : node.file}</p>
      {what?.movedFrom && <p className="panel-note">{m.ui.movedFrom(what.movedFrom)}</p>}
      {source?.stale && (
        <div className="panel-stale" role="status">
          <span>{m.ui.stale}</span>
          <button type="button" className="button" data-testid="btn-refresh-panel" disabled={refreshing} onClick={onRefresh}>
            {m.ui.refresh}
          </button>
        </div>
      )}
      {changes && what?.status === "changed"
        ? <ChangedTabs key={id} {...props} changes={changes} what={what}>{body}</ChangedTabs> : body}
    </aside>
  )
}

export function CodePanel(props: CodePanelProps) {
  const answer = useSource(props.index, props.id)
  return <CodeView {...props} answer={answer} />
}
