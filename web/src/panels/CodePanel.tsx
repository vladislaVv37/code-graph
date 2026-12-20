// The code panel: the right column of the workspace that a double click on a function opens. It shows where the node
// is, its signature and doc, its code as it is on disk now, its direct neighbours, its external calls and the calls
// that were not counted.
import hljs from "highlight.js/lib/core"
import javascript from "highlight.js/lib/languages/javascript"
import typescript from "highlight.js/lib/languages/typescript"
import xml from "highlight.js/lib/languages/xml"
import { useEffect, useMemo, useState } from "react"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { NodeSource } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { fetchSource } from "../api.js"
import { codeLanguage, editorLink, neighbours, notCountedSites, type Neighbour } from "../details.js"

// Only what the project's files need: JavaScript and TypeScript, and XML, which both embed for JSX
hljs.registerLanguage("javascript", javascript)
hljs.registerLanguage("typescript", typescript)
hljs.registerLanguage("xml", xml)

export interface CodePanelProps {
  index: GraphIndex                   // the graph on the screen; a new one (after a refresh) asks for the code again
  id: string                          // the graph node whose code is shown
  refreshing: boolean                 // a refresh is running: its button in the panel is disabled
  onRefresh(): void                   // what btn-refresh does
  onClose(): void
  onSelect(id: string): void          // a name in the lists of callers and callees was clicked
}

/** The answer of the server for the code of the node. */
export type CodeAnswer = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; source: NodeSource }

/** The code as markup: highlight.js escapes the text it is given, so this is the only markup the panel inserts. */
const highlighted = (source: NodeSource) => hljs.highlight(source.code, { language: codeLanguage(source.file), ignoreIllegals: true }).value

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

/** What the panel draws for an answer; CodePanel asks the server and hands the answer here. */
export function CodeView({ index, id, answer, refreshing, onRefresh, onClose, onSelect }: CodePanelProps & { answer: CodeAnswer }) {
  const node = index.nodeById.get(id)
  const near = useMemo(() => neighbours(index, id), [index, id])
  const sites = useMemo(() => notCountedSites(index, id), [index, id])
  const code = useMemo(() => (answer.status === "ready" ? highlighted(answer.source) : ""), [answer])
  if (!node) return null
  const source = answer.status === "ready" ? answer.source : undefined
  return (
    <aside className="code-panel" data-testid="code-panel" aria-label={m.ui.codeOf(node.name)}>
      <header className="panel-head">
        <h2 className="panel-name" title={node.name}>{node.name}</h2>
        <button type="button" className="button panel-close" aria-label={m.ui.closePanel} title={m.ui.closePanel} onClick={onClose}>✕</button>
      </header>
      <p className="panel-place path">{source ? `${source.file}:${source.startLine}-${source.endLine}` : node.file}</p>
      <p className="panel-signature">{node.signature}</p>
      {node.doc && <p className="panel-doc">{node.doc}</p>}
      <a className="panel-link" href={editorLink(index.graph.root, node.file, node.startLine)}>{m.ui.openInEditor}</a>

      {source?.stale && (
        <div className="panel-stale" role="status">
          <span>{m.ui.stale}</span>
          <button type="button" className="button" data-testid="btn-refresh-panel" disabled={refreshing} onClick={onRefresh}>
            {m.ui.refresh}
          </button>
        </div>
      )}
      {answer.status === "ready" && <pre className="code"><code className="hljs" dangerouslySetInnerHTML={{ __html: code }} /></pre>}
      {answer.status === "loading" && <p className="panel-note" role="status">{m.ui.loadingCode}</p>}
      {answer.status === "failed" && <p className="panel-note" role="alert">{m.ui.codeFailed(answer.message)}</p>}

      <NeighbourList title={m.callersTitle} list={near.callers} onSelect={onSelect} />
      <NeighbourList title={m.calleesTitle} list={near.callees} onSelect={onSelect} />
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
    </aside>
  )
}

/** Asks the server for the code of the node when the panel opens and again for every new graph (a refresh). */
export function CodePanel(props: CodePanelProps) {
  const { index, id } = props
  const [answer, setAnswer] = useState<{ for: [GraphIndex, string]; answer: CodeAnswer } | null>(null)
  useEffect(() => {
    let live = true
    fetchSource(id).then(
      (source) => { if (live) setAnswer({ for: [index, id], answer: { status: "ready", source } }) },
      (error: unknown) => {
        if (live) setAnswer({ for: [index, id], answer: { status: "failed", message: error instanceof Error ? error.message : String(error) } })
      },
    )
    return () => { live = false }
  }, [index, id])
  // an answer for another node or another graph is not shown: the panel says that the code is on its way
  const current = answer && answer.for[0] === index && answer.for[1] === id ? answer.answer : { status: "loading" as const }
  return <CodeView {...props} answer={current} />
}
