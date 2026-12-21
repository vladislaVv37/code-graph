import { memo } from "react"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { ChangeReport } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { listSections, type ListRow, type RowTarget } from "../changes/list.js"

interface Props {
  report: ChangeReport
  index: GraphIndex
  inGit: boolean
  onRow(target: RowTarget): void
}

function Row({ row, onRow }: { row: ListRow; onRow: Props["onRow"] }) {
  const props = { className: "list-row", "data-testid": "list-row", "data-sign": row.sign, "data-tone": row.tone }
  const content = (
    <>
      <span className="row-sign" aria-hidden="true">{row.sign}</span>
      <span className="row-text">{row.text}</span>
      {row.detail && <span className="row-detail">{row.detail}</span>}
    </>
  )
  return row.target
    ? <button type="button" {...props} onClick={() => onRow(row.target)}>{content}</button>
    : <div {...props}>{content}</div>
}

/** Changing the selection or dragging the canvas does not rebuild the list. */
export const ChangeList = memo(function ChangeList({ report, index, inGit, onRow }: Props) {
  const { sections, notes } = listSections(report, index, inGit, m)
  return (
    <aside className="change-list" data-testid="change-list" aria-label={m.ui.changes}>
      {sections.map(section => {
        const rows = section.rows.map(row => <Row key={row.key} row={row} onRow={onRow} />)
        const id = "list-" + section.key
        return section.folded
          ? <details key={section.key} data-testid={id}><summary>{section.title}</summary>{rows}</details>
          : <section key={section.key} data-testid={id}><h3>{section.title}</h3>{rows}</section>
      })}
      {notes.map((text, i) => <p key={i} className="list-note">{text}</p>)}
    </aside>
  )
})
