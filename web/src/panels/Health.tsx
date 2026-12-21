import { useEffect, useId, useRef, useState } from "react"
import { missingImportText, scanWarnings, syntaxText } from "../../../src/core/graph/diagnostics.js"
import type { CallSites, IndexStats, SkippedFile } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { editorLink, healthWarnings } from "../details.js"

export interface HealthProps {
  stats: IndexStats
  skipped?: SkippedFile[]
  projectRoot?: string
}

const PAGE = 20
type Warning = string | { file: string; line?: number; text?: string }

/** Only mount a page of each category, even when a project has thousands of missed calls. */
function Group({ label, count, items, projectRoot }: { label: string; count: number; items: Warning[]; projectRoot?: string }) {
  const [limit, setLimit] = useState(PAGE)
  const heading = <span className="health-heading"><span>{label}</span><span className="health-count">{count}</span></span>
  if (!items.length) return heading
  const location = (item: Warning) => {
    if (typeof item === "string") return item
    const text = item.text ?? `${item.file}:${item.line}`
    if (!projectRoot) return text
    return <a href={editorLink(projectRoot, item.file, item.line ?? 1)} title={m.ui.openInEditor}>{text}</a>
  }
  return (
    <details open={items.length <= PAGE || label === m.diagnostics.syntax}>
      <summary>{heading}</summary>
      <ul className="health-items">
        {items.slice(0, limit).map((item, at) => <li key={at}>{location(item)}</li>)}
      </ul>
      {limit < items.length && (
        <button type="button" className="button" onClick={() => setLimit(limit + PAGE)}>
          {m.ui.nextItems(Math.min(PAGE, items.length - limit))}
        </button>
      )}
    </details>
  )
}

export function HealthList({ stats, skipped = [], projectRoot, id }: HealthProps & { id?: string }) {
  const syntax = stats.syntaxErrors ?? []
  const scan = scanWarnings(stats)
  const sites = (kind: Exclude<keyof CallSites, "file">) =>
    (stats.callSites ?? []).flatMap(site => (site[kind] ?? []).map(line => ({ file: site.file, line })))
  return (
    <div className="health-list" id={id} data-testid="health-list">
      {syntax.length > 0 && <Group label={m.diagnostics.syntax} count={syntax.length} projectRoot={projectRoot}
        items={syntax.map(e => ({ file: e.file, line: e.line, text: syntaxText(e) }))} />}
      {scan.length > 0 && <Group label={m.ui.scanWarnings} count={scan.length} items={scan} />}
      <Group label={m.stat.unresolvedImports} count={stats.unresolvedImports.length} projectRoot={projectRoot}
        items={stats.unresolvedImports.map(item => ({ file: item.file, line: item.line, text: missingImportText(item) }))} />
      <Group label={m.stat.unlinkedReferences} count={stats.unlinkedReferences} items={sites("unlinked")} projectRoot={projectRoot} />
      <Group label={m.stat.skippedFiles} count={stats.skippedFiles} projectRoot={projectRoot}
        items={skipped.map(f => ({ file: f.path, text: m.diagnostics.skipped(f.path, f.reason) }))} />
      <Group label={m.stat.dynamicCalls} count={stats.dynamicCalls} items={sites("dynamic")} projectRoot={projectRoot} />
      <Group label={m.stat.unresolvedMemberCalls} count={stats.unresolvedMemberCalls} items={sites("unresolved")} projectRoot={projectRoot} />
    </div>
  )
}

export function Health({ stats, skipped, projectRoot }: HealthProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const badge = useRef<HTMLButtonElement>(null)
  const listId = useId()
  const warnings = healthWarnings(stats)
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", closeOutside)
    return () => document.removeEventListener("pointerdown", closeOutside)
  }, [open])
  return (
    <div ref={root} className="health" onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation()
        setOpen(false)
        badge.current?.focus()
      }
    }} onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <button ref={badge} type="button" className={`button health-badge${warnings ? " has-warnings" : ""}`} data-testid="health"
        aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-label={m.ui.healthSummary(warnings)} title={m.ui.health} onClick={() => setOpen(!open)}>
        {warnings === 0 ? "✓" : `⚠ ${warnings}`}
      </button>
      {open && <HealthList stats={stats} skipped={skipped} projectRoot={projectRoot} id={listId} />}
    </div>
  )
}
