// The summary of a selection: what it is, what it affects, and the buttons that act on it.
import { useRef, useState } from "react"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import type { BlastRadius, EntryPoint } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { beamFits, CANVAS_BUDGET, entryOf } from "../state.js"

export interface SummaryProps {
  label: string                       // the name of the selection (selectionLabel)
  radius: BlastRadius
  sureOnly: boolean                   // the toggle "Sure links only" is pressed
  onSureOnly(on: boolean): void
  currentBeam?: boolean
  onBeam(): void                      // "Show full beam": the beam of the selection, offered while it fits the budget
  paths?: { index: GraphIndex; show(entry: EntryPoint): void }
}

/** A busy function may have hundreds of entries. Only draw the list when asked. */
function Paths({ radius, label, paths }: Pick<SummaryProps, "radius" | "label"> & { paths: NonNullable<SummaryProps["paths"]> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="button" data-testid="show-path" aria-haspopup="dialog" title={m.trail.fromEntry}
        onClick={() => { setOpen(true); dialog.current?.showModal() }}>
        {m.trail.showPath} <span aria-hidden="true">⌄</span>
      </button>
      <dialog className="path-list" ref={dialog} aria-label={m.trail.fromEntry} onClose={() => setOpen(false)}
        onKeyDown={e => { if (e.key === "Escape") e.stopPropagation() }}>
        {open && <header className="panel-head">
          <h2 className="panel-name" title={label}>{m.trail.pathTo(label)}</h2>
          <button className="button panel-close" type="button" aria-label={m.ui.closePanel} onClick={() => dialog.current?.close()}>✕</button>
        </header>}
        {open && radius.entryPoints.map(({ id, viaUnsure }) => {
          const entry = entryOf(paths.index, id)!
          return (
            <button type="button" key={id} className="path-option" data-testid="path-entry" title={id}
              onClick={() => { dialog.current?.close(); paths.show(entry) }}>
              <span>{entry.label}{viaUnsure && <span title={m.ui.unsureOnly}> ?</span>}</span>
              <span className="path">{entry.file}:{entry.line}</span>
              <span>{m.trail.showPath} →</span>
            </button>
          )
        })}
      </dialog>
    </>
  )
}

export function Summary({ label, radius, sureOnly, currentBeam, onSureOnly, onBeam, paths }: SummaryProps) {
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
        {paths && s.entryPoints > 0 && <Paths label={label} radius={radius} paths={paths} />}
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
