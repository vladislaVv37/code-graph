import type { DiffLine } from "../../../src/core/changes/lineDiff.js"
import { messages as m } from "../../../src/i18n/index.js"
import { noLinesText, type CallRow, type NoLines, type WhatChanged } from "../changes/whatChanged.js"

export type LinesAnswer =
  | { status: "loading" }
  | { status: "ready"; rows: DiffLine[]; beforeStart: number; afterStart: number }     // the first line numbers of the two texts
  | { status: "none"; reason: NoLines; error?: string }

type Select = (id: string) => void

export function CallList({ title, rows, testId, onSelect }: { title: string; rows: CallRow[]; testId: string; onSelect: Select }) {
  return (
    <section className="panel-section" data-testid={testId}>
      <h3 className="panel-heading">{m.ui.sectionTitle(title, rows.length)}</h3>
      <ul className="panel-list">
        {rows.map((row, i) => (
          <li key={i} className="panel-row">
            {row.gone ? <span className="code-name" title={row.id}>{row.name}</span>
              : <button type="button" className="name-button" title={row.id} onClick={() => onSelect(row.id)}>{row.name}</button>}
            <span className="path" title={row.file}>{row.file}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function CallChanges({ calls, onSelect }: { calls: WhatChanged["calls"]; onSelect: Select }) {
  return (
    <>
      {calls.added.length > 0 && <CallList title={m.ui.callsAdded} rows={calls.added} testId="calls-added" onSelect={onSelect} />}
      {calls.removed.length > 0 && <CallList title={m.ui.callsRemoved} rows={calls.removed} testId="calls-removed" onSelect={onSelect} />}
    </>
  )
}

function LineRows({ rows, beforeStart, afterStart }: Extract<LinesAnswer, { status: "ready" }>) {
  return (
    <div className="code diff" tabIndex={0} role="region" aria-label={m.ui.tabChanges}>
      {rows.map(({ before, after, kind, text }, i) => (
        <div key={i} className="diff-line" data-testid="diff-line" data-kind={kind}>
          <span className="line-no">{before === undefined ? "" : beforeStart + before - 1}</span>
          <span className="line-no">{after === undefined ? "" : afterStart + after - 1}</span>
          <span>{kind === "same" ? " " : m.ui.changeSign[kind]}</span>
          <code>{text}</code>
        </div>
      ))}
    </div>
  )
}

function GraphDetails({ what }: { what: WhatChanged }) {
  const { signature, doc, lines } = what
  if (what.bodyOnly) return <p className="panel-note">{m.ui.bodyOnly}</p>
  return (
    <>
      {signature && <dl className="change-fields">
        <dt>{m.ui.signatureWas}</dt><dd><code>{signature.before}</code></dd>
        <dt>{m.ui.signatureNow}</dt><dd><code>{signature.after}</code></dd>
      </dl>}
      {doc && <dl className="change-fields">
        <dt>{m.ui.docWas}</dt><dd>{doc.before ?? m.ui.noDoc}</dd>
        <dt>{m.ui.docNow}</dt><dd>{doc.after ?? m.ui.noDoc}</dd>
      </dl>}
      {lines && <p className="panel-note">{m.ui.linesWere(...lines.before, ...lines.after)}</p>}
    </>
  )
}

export function WhatChangedView({ what, inGit, lines, onSelect }: {
  what: WhatChanged; inGit: boolean; lines: LinesAnswer; onSelect: Select
}) {
  return (
    <section data-testid="what-changed">
      {lines.status === "loading" && <p className="panel-note" role="status">{m.ui.loadingCode}</p>}
      {lines.status === "ready" && <LineRows {...lines} />}
      {lines.status === "none" && (
        <>
          <p className="panel-note" role={lines.reason === "failed" ? "alert" : undefined}>
            {noLinesText(lines.reason, inGit, m, lines.error)}
          </p>
          <GraphDetails what={what} />
        </>
      )}
      <CallChanges calls={what.calls} onSelect={onSelect} />
    </section>
  )
}
