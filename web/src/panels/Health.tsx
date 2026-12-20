// The index health badge of the header: how many warnings the indexing left, and on a click the list of them.
import { useId, useState } from "react"
import type { IndexStats } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { healthWarnings } from "../details.js"

export interface HealthProps {
  stats: IndexStats                   // of the graph on the screen
}

/** The warnings in full: the unresolved imports as `file: specifier`, then the counts the badge does not hold. */
export function HealthList({ stats, id }: HealthProps & { id?: string }) {
  const counts: [string, number][] = [
    [m.stat.unlinkedReferences, stats.unlinkedReferences],
    [m.stat.skippedFiles, stats.skippedFiles],
    [m.stat.dynamicCalls, stats.dynamicCalls],
    [m.stat.unresolvedMemberCalls, stats.unresolvedMemberCalls],
  ]
  return (
    <div className="health-list" id={id} data-testid="health-list">
      <p className="health-heading">
        <span>{m.stat.unresolvedImports}</span>
        <span className="health-count">{stats.unresolvedImports.length}</span>
      </p>
      {stats.unresolvedImports.length > 0 && (
        <ul className="health-imports">
          {stats.unresolvedImports.map((item, at) => (
            <li key={at} className="path" title={`${item.file}: ${item.specifier}`}>{item.file}: {item.specifier}</li>
          ))}
        </ul>
      )}
      <dl className="health-counts">
        {counts.map(([label, count]) => (
          <div key={label} className="health-row">
            <dt>{label}</dt>
            <dd className="health-count">{count}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export function Health({ stats }: HealthProps) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const warnings = healthWarnings(stats)
  return (
    <div className="health">
      <button type="button" className="button health-badge" data-testid="health" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-label={m.ui.healthSummary(warnings)} title={m.ui.health} onClick={() => setOpen(!open)}>
        {warnings === 0 ? "✓" : `⚠ ${warnings}`}
      </button>
      {open && <HealthList stats={stats} id={listId} />}
    </div>
  )
}
