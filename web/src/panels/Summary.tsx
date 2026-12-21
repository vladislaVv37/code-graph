// The summary of a selection: what it is, what it affects, and the buttons that act on it.
import type { BlastRadius } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { beamFits, CANVAS_BUDGET } from "../state.js"

export interface SummaryProps {
  label: string                       // the name of the selection (selectionLabel)
  radius: BlastRadius
  sureOnly: boolean                   // the toggle "Sure links only" is pressed
  onSureOnly(on: boolean): void
  currentBeam?: boolean
  onBeam(): void                      // "Show full beam": the beam of the selection, offered while it fits the budget
}

export function Summary({ label, radius, sureOnly, currentBeam, onSureOnly, onBeam }: SummaryProps) {
  const s = radius.summary
  const fits = beamFits(radius)
  return (
    <div className="summary" data-testid="summary">
      <span className="summary-name" title={label}>{label}</span>
      <div className="summary-lines">
        <p className="summary-line">
          <strong>{m.affected(s.entryPoints, s.functions, s.unsureFunctions)}</strong>
          {s.tests > 0 && <span>{m.tests(s.tests)}</span>}
        </p>
        <p className="summary-line">
          <span>{m.uses(s.uses)}</span>
          {s.notCounted > 0 && <span>{m.notCounted(s.notCounted)}</span>}
        </p>
      </div>
      <div className="summary-actions">
        <button type="button" className="button" data-testid="btn-beam" onClick={onBeam} disabled={!fits || currentBeam}
          title={currentBeam ? m.ui.currentBeam : fits ? undefined : m.ui.beamTooBig(radius.targets.length, CANVAS_BUDGET)}>
          {m.ui.showBeam}
        </button>
        <button type="button" className="button" data-testid="btn-sure-only" aria-pressed={sureOnly}
          onClick={() => onSureOnly(!sureOnly)}>
          {m.ui.sureOnly}
        </button>
      </div>
    </div>
  )
}
