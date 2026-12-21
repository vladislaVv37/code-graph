// Grow the result list a page at a time. Arrow keys can select any hit, including those not yet drawn.
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import { search } from "../../../src/core/graph/search.js"
import type { SearchHit } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { hitKind } from "../state.js"

const PAGE = 40

export interface SearchBoxProps {
  index: GraphIndex
  hideTests: boolean                               // while the tests are hidden, hits in test files are left out
  inputRef: RefObject<HTMLInputElement | null>     // the screen moves the focus into the field (the keys "/" and Ctrl+K)
  onPick(hit: SearchHit): void                     // a hit was picked: the screen acts on it (hitActions)
}

/** Filter before counting, so hiding tests never leaves gaps in the keyboard order. */
function findHits(index: GraphIndex, query: string, hideTests: boolean): SearchHit[] {
  if (query === "") return []
  const found = search(index, query, Infinity)
  return hideTests ? found.filter(hit => !index.fileByPath.get(hit.file)?.isTest) : found
}

/** Where a hit is: `file:line`; a file is its own place, which its label already says. */
const placeOf = (hit: SearchHit) => (hit.type === "file" ? "" : hit.line === undefined ? hit.file : `${hit.file}:${hit.line}`)

export function SearchBox({ index, hideTests, inputRef, onPick }: SearchBoxProps) {
  const [text, setText] = useState("")
  const [open, setOpen] = useState(false)
  const [mark, setMark] = useState(0)
  const [limit, setLimit] = useState(PAGE)
  const active = useRef<HTMLLIElement>(null)
  const id = useId()
  const listId = `${id}-hits`

  const query = text.trim()
  const hits = useMemo(() => findHits(index, query, hideTests), [index, query, hideTests])
  const listed = open && query !== ""
  const marked = Math.min(mark, Math.max(0, hits.length - 1))
  const optionId = (at: number) => `${id}-hit-${at}`

  useLayoutEffect(() => {
    if (listed) active.current?.scrollIntoView({ block: "nearest" })
  }, [listed, hits, marked])

  const pick = (hit: SearchHit) => {
    onPick(hit)
    setText("")
    setOpen(false)
    setMark(0)
    inputRef.current?.blur()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || (event.key === "Enter" && event.nativeEvent.keyCode === 229)) return
    const byKey: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }
    const step = byKey[event.key]
    if (step) {
      if (!listed || hits.length === 0) return
      event.preventDefault()
      const next = Math.min(hits.length - 1, Math.max(0, marked + step))
      if (next >= limit) setLimit(limit + PAGE)
      setMark(next)
    } else if (event.key === "Enter") {
      if (!listed || hits.length === 0) return
      event.preventDefault()
      pick(hits[marked])
    } else if (event.key === "Escape") {
      event.preventDefault()
      setOpen(false)
      inputRef.current?.blur()
    }
  }

  return (
    <div className="search-box">
      <input ref={inputRef} className="search" type="text" data-testid="search" placeholder={m.ui.search} aria-label={m.ui.search}
        role="combobox" aria-autocomplete="list" aria-expanded={listed} aria-controls={listed ? listId : undefined}
        aria-activedescendant={listed && hits.length > 0 ? optionId(marked) : undefined}
        spellCheck={false} autoComplete="off" value={text}
        onChange={(event) => { setText(event.target.value); setOpen(true); setMark(0); setLimit(PAGE) }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
      {listed && (
        <div className="search-popup" onMouseDown={event => event.preventDefault()}>
          <div className="search-count" data-testid="search-count" role="status">{m.ui.searchCount(hits.length)}</div>
          <ul className="search-list" id={listId} role="listbox" aria-label={m.ui.searchResults}
            onScroll={({ currentTarget: list }) => {
              if (limit < hits.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 64) setLimit(limit + PAGE)
            }}>
            {hits.length === 0
              ? <li className="search-empty" role="option" aria-disabled="true" aria-selected="false">{m.notFound(query)}</li>
              : hits.slice(0, limit).map((hit, at) => (
                <li key={`${hit.type}:${hit.id}`} ref={at === marked ? active : undefined} id={optionId(at)}
                  className="search-hit" role="option" aria-selected={at === marked} aria-posinset={at + 1} aria-setsize={hits.length}
                  data-testid="search-hit" onClick={() => pick(hit)}>
                  <span className="hit-label" title={hit.label}>{hit.label}</span>
                  <span className="hit-place" title={placeOf(hit)}>{placeOf(hit)}</span>
                  <span className="hit-kind">{hitKind(index, hit)}</span>
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  )
}
