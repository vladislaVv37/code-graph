import { useEffect, useRef, useState } from "react"
import type { ActivityEntry } from "../../../src/core/model.js"
import { messages } from "../../../src/i18n/index.js"
import { argumentOf, size, type AgentSlice } from "./model.js"
import type { Activity } from "./useActivity.js"

const m = messages.agent
const command = "codegraph mcp --activity"

function Setup() {
  const [status, setStatus] = useState("")
  async function copy() {
    try { await navigator.clipboard.writeText(command); setStatus(m.copied) }
    catch { setStatus(m.manual) }
  }
  return (
    <div className="agent-setup" data-testid="agent-setup">
      <h3>{m.empty}</h3>
      <p>{m.setup}</p>
      <code>{command}</code>
      <button type="button" className="button" onClick={copy}>{m.copy}</button>
      <span role="status">{status}</span>
      <p>{m.privacy}</p>
    </div>
  )
}

export function AgentButton({ feed }: { feed: Activity }) {
  return (
    <button type="button" data-testid="btn-agent" className="button agent-toggle" aria-expanded={feed.open}
      data-follow={feed.follow} title={feed.follow ? m.followHint : m.calls} onClick={feed.toggle}>
      {m.title}
      {feed.unread && <span className="agent-dot" role="img" aria-label={m.unread} />}
    </button>
  )
}

export function ActivityFeed({ feed, current }: { feed: Activity; current?: ActivityEntry }) {
  const list = useRef<HTMLDivElement>(null)
  const latest = feed.entries.at(-1)?.id
  useEffect(() => {
    if (feed.follow && list.current) list.current.scrollTop = 0
  }, [latest, feed.follow])
  return (
    <aside className="agent-feed" data-testid="agent-feed" aria-label={m.calls}>
      <div className="agent-heading">
        <h2>{m.calls}</h2>
        <button type="button" className="button agent-follow" data-testid="agent-follow" aria-pressed={feed.follow}
          onClick={feed.toggleFollow} title={m.followHint}>{m.follow}</button>
      </div>
      {feed.error && <p className="agent-warning" role="alert">{m.error}</p>}
      <div className="agent-calls" ref={list}>
        {!feed.loaded && !feed.error && <p className="notice">{messages.ui.loading}</p>}
        {feed.loaded && !feed.error && !feed.entries.length && <Setup />}
        {feed.entries.slice().reverse().map(entry => {
          const argument = argumentOf(entry)
          const date = new Date(entry.at)
          return (
            <button type="button" className="agent-call" data-testid="agent-call" key={entry.id}
              aria-current={entry.id === current?.id} onClick={() => feed.select(entry)}>
              <strong>{entry.tool}</strong>
              <time dateTime={entry.at} title={date.toLocaleString()}>{date.toTimeString().slice(0, 8)}</time>
              {argument && <span className="agent-argument" title={argument}>{argument}</span>}
              <span className="agent-stats">{m.nodes(entry.idsTotal)} · {size(entry.bytes)} · {entry.ms} ms</span>
              {entry.error && <span className="agent-warning">{m.failed}</span>}
              {feed.mismatch(entry) && <span className="agent-warning">{m.another}</span>}
            </button>
          )
        })}
      </div>
    </aside>
  )
}

export function AgentSummary({ slice, feed }: { slice: AgentSlice; feed: Activity }) {
  const { entry, page, pages, missing, hidden, omitted } = slice
  const source = ["blast_radius", "function", "trail"].includes(entry.tool) && entry.files > 0
  return (
    <div className="agent-summary" data-testid="agent-summary">
      <div>
        <p>
          <strong>{entry.error ? m.failed : m.returned}</strong>
          <span>{size(entry.bytes)}</span>
          <span>{m.nodes(entry.idsTotal)}</span>
          <span>{m.files(entry.files)}</span>
          {source && <span>{m.sources(size(entry.sourceBytes))}</span>}
        </p>
        {feed.mismatch(entry) && <p className="agent-warning">{m.mismatch}</p>}
        {missing > 0 && <p className="agent-warning">{m.missing(missing)}</p>}
        {hidden > 0 && <p>{m.hidden(hidden)}</p>}
        {omitted > 0 && <p>{m.omitted(omitted)}</p>}
        {!entry.idsTotal && <p>{m.none}</p>}
      </div>
      {pages > 1 && (
        <div className="agent-paging">
          <button type="button" className="button" disabled={!page} onClick={() => feed.select(entry, page - 1)}>{m.previous}</button>
          <span>{m.page(page + 1, pages)}</span>
          <button type="button" className="button" disabled={page + 1 === pages} onClick={() => feed.select(entry, page + 1)}>{m.next}</button>
        </div>
      )}
    </div>
  )
}
