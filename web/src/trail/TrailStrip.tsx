import { messages as m } from "../../../src/i18n/index.js"
import { beamFits, CANVAS_BUDGET, type Action } from "../state.js"
import type { Walk } from "./model.js"

interface SwitchProps {
  targets: string[]
  entryPoint?: string
  beam: boolean
  trail: boolean
  dispatch(action: Action): void
}

export function ViewSwitch({ targets, entryPoint, beam, trail, dispatch }: SwitchProps) {
  const fits = beamFits({ targets })
  const single = entryPoint !== undefined || targets.length === 1
  return (
    <div className="view-switch" role="group" aria-label={m.trail.mode}>
      <button type="button" data-testid="mode-beam" aria-pressed={beam} disabled={!fits}
        title={fits ? undefined : m.ui.beamTooBig(targets.length, CANVAS_BUDGET)}
        onClick={() => { if (!beam) dispatch({ type: "showBeam", targets, entryPoint }) }}>
        {m.trail.radius}
      </button>
      <button type="button" data-testid="mode-trail" aria-pressed={trail} disabled={!single}
        title={single ? undefined : m.trail.single}
        onClick={() => { if (!trail) dispatch({ type: "showTrail", targets, entryPoint }) }}>
        {m.trail.title}
      </button>
    </div>
  )
}

interface StripProps {
  walk: Walk
  destination?: string
  back(): void
  sureOnly: boolean
  onSureOnly(on: boolean): void
}

export function TrailStrip({ walk, destination, back, sureOnly, onSureOnly }: StripProps) {
  const { path, counts } = walk
  const warning = path && !path.found ? (path.truncated ? m.trail.pathLimit : m.trail.noPath)
    : walk.truncated ? m.trail.truncated : undefined
  return (
    <div className="trail-summary" data-testid="trail-summary">
      <div>
        {counts && <strong>{m.trail.summary(counts)}</strong>}
        {path && <strong>{m.trail.pathTo(destination!)}{path.found &&
          ` · ${path.certainty === "sure" ? m.trail.surePath : m.trail.unsurePath}`}</strong>}
        {warning && <span className="trail-warning">{warning}</span>}
        <p data-testid="static-order">{m.trail.note}</p>
      </div>
      <div className="summary-actions">
        {path && <button type="button" className="button" data-testid="back-to-beam" onClick={back}>← {m.trail.back}</button>}
        <button type="button" className="button" data-testid="btn-sure-only" aria-pressed={sureOnly}
          onClick={() => onSureOnly(!sureOnly)}>{m.ui.sureOnly}</button>
      </div>
    </div>
  )
}
