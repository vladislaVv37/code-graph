import { basePick } from "../../../src/core/changes/titles.js"
import { messages as m } from "../../../src/i18n/index.js"
import { buttonText } from "../changes/summary.js"
import type { ChangesState } from "../screen.js"

interface Props {
  changes: ChangesState
  saving?: boolean
  onToggle(): void
  onPick(id: string | undefined): void
  onSnapshot(): void
}

export function ChangesBar({ changes, saving, onToggle, onPick, onSnapshot }: Props) {
  const { pinned, options, report, status, pictured, wanted } = changes
  // A commit can drop out of the list of recent commits while it is still the base of the report.
  const choices = pinned && report?.base && !options.some(option => option.id === pinned)
    ? [...options, { id: pinned, info: report.base }] : options
  const busy = status === "loading" || (pictured && wanted && status === "idle")
  return (
    <div className="changes-bar">
      <button type="button" className="button" data-testid="btn-changes" aria-pressed={changes.on}
        disabled={busy} onClick={onToggle}>{buttonText(changes, m)}</button>
      {choices.length > 0 && (
        <select className="base-picker" data-testid="base-picker" aria-label={m.ui.compareWith}
          value={pinned ?? ""} onChange={event => onPick(event.currentTarget.value || undefined)}>
          <option value="">{m.ui.defaultBase}</option>
          {choices.map(({ id, info }) => <option key={id} value={id}>{basePick(info, m)}</option>)}
        </select>
      )}
      <button type="button" className="button" data-testid="btn-snapshot" disabled={!pictured || saving}
        onClick={onSnapshot}>{m.ui.saveSnapshot}</button>
    </div>
  )
}
