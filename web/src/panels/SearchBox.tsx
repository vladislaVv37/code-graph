// The search field of the header: a combobox over a list of up to 12 hits. The nodes of the canvas are not keyboard
// stops, so this is the keyboard's way to any node: the arrows move the mark through the hits, Enter picks the marked one.
import { useId, useMemo, useState, type KeyboardEvent, type RefObject } from "react"
import type { GraphIndex } from "../../../src/core/graph/index.js"
import { search } from "../../../src/core/graph/search.js"
import type { SearchHit } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { hitKind } from "../state.js"

const MAX_HITS = 12

export interface SearchBoxProps {
  index: GraphIndex
  hideTests: boolean                               // while the tests are hidden, hits in test files are left out
  inputRef: RefObject<HTMLInputElement | null>     // the screen moves the focus into the field (the keys "/" and Ctrl+K)
  onPick(hit: SearchHit): void                     // a hit was picked: the screen acts on it (hitActions)
}

/** The hits for a text, best first. The test files are dropped before the cap, so that 12 are shown when there are 12. */
function findHits(index: GraphIndex, query: string, hideTests: boolean): SearchHit[] {
  if (query === "") return []
  const found = search(index, query, hideTests ? Infinity : MAX_HITS)
  return (hideTests ? found.filter((hit) => !index.fileByPath.get(hit.file)?.isTest) : found).slice(0, MAX_HITS)
}

/** Where a hit is: `file:line`; a file is its own place, which its label already says. */
const placeOf = (hit: SearchHit) => (hit.type === "file" ? "" : hit.line === undefined ? hit.file : `${hit.file}:${hit.line}`)

export function SearchBox({ index, hideTests, inputRef, onPick }: SearchBoxProps) {
  const [text, setText] = useState("")
  const [open, setOpen] = useState(false)
  const [mark, setMark] = useState(0)
  const id = useId()
  const listId = `${id}-hits`

  const query = text.trim()
  const hits = useMemo(() => findHits(index, query, hideTests), [index, query, hideTests])
  const listed = open && query !== ""
  const marked = Math.min(mark, Math.max(0, hits.length - 1))
  const optionId = (at: number) => `${id}-hit-${at}`

  const pick = (hit: SearchHit) => {
    onPick(hit)
    setText("")
    setOpen(false)
    setMark(0)
    inputRef.current?.blur()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return                   // the keys of an input method belong to it
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!listed || hits.length === 0) return
      event.preventDefault()
      setMark(Math.min(hits.length - 1, Math.max(0, marked + (event.key === "ArrowDown" ? 1 : -1))))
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
        role="combobox" aria-autocomplete="list" aria-expanded={listed} aria-controls={listId}
        aria-activedescendant={listed && hits.length > 0 ? optionId(marked) : undefined}
        spellCheck={false} autoComplete="off" value={text}
        onChange={(event) => { setText(event.target.value); setOpen(true); setMark(0) }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
      {listed && (
        // a press on the list must not take the focus from the field, or the field would close the list before the click
        <ul className="search-list" id={listId} role="listbox" aria-label={m.ui.searchResults} onMouseDown={(event) => event.preventDefault()}>
          {hits.length === 0
            ? <li className="search-empty" role="option" aria-disabled="true" aria-selected="false">{m.notFound(query)}</li>
            : hits.map((hit, at) => (
              <li key={`${hit.type}:${hit.id}`} id={optionId(at)} className="search-hit" role="option" aria-selected={at === marked}
                data-testid="search-hit" onClick={() => pick(hit)}>
                <span className="hit-label" title={hit.label}>{hit.label}</span>
                <span className="hit-place">{placeOf(hit)}</span>
                <span className="hit-kind">{hitKind(index, hit)}</span>
              </li>
            ))}
        </ul>
      )}
    </div>
  )
}
