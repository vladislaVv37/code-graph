import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { displayName, type GraphIndex } from "../../../src/core/graph/index.js"
import { stepChain, stepDescription } from "../../../src/core/graph/trail.js"
import type { EntryPoint, TrailResult, TrailStep } from "../../../src/core/model.js"
import { messages as m } from "../../../src/i18n/index.js"
import { CANVAS_BUDGET } from "../state.js"
import { Connections } from "./Connections.js"
import { foldsOf, nextLine, visibleSteps, type Walk } from "./model.js"

interface Props {
  index: GraphIndex
  walk: Walk
  entry?: EntryPoint
  active?: number
  onStep(id: string, step: number, line?: number): void
  closePanel(): void
}

type ScrollTarget = "start" | "step" | "result"

function LinkLabel({ via }: Pick<TrailStep, "via">) {
  if (!via || (via.kind === "call" && via.certainty === "sure")) return null
  const unsure = via.certainty === "unsure"
  return (
    <span className="trail-via" data-unsure={unsure} title={m.trail.line(via.line)}>
      {m.trail.via[via.kind]}{unsure && ` ? · ${via.reason ?? m.trail.unsure}`}
    </span>
  )
}

function EffectButton({ result, selected, onSelect, place, file, chain, number }: {
  result: TrailResult; number: number; selected: boolean; onSelect(): void; place: "node" | "inline" | "result"; file: string; chain?: number[]
}) {
  const { effect, step, alsoFrom } = result
  const label = [m.trail.kind[effect.kind], effect.access && m.trail.access[effect.access]].filter(Boolean).join(" · ")
  const source = `${file}:${effect.lines[0]}`
  const extra = alsoFrom.length ? `${m.trail.also} ${alsoFrom.join(", ")}` : ""
  return (
    <button type="button" className={`trail-effect effect-${place}`} onClick={onSelect} aria-pressed={selected}
      data-testid={`trail-effect-${place}`} data-step={step} data-kind={effect.kind} data-result={number}
      title={[`${effect.name} (${effect.module})`, source, extra].filter(Boolean).join("\n")}>
      <span className="effect-kind">{label}</span>
      <span className="effect-name">{effect.name}{effect.count > 1 && ` ×${effect.count}`}</span>
      {place === "node" && <span className="path">{effect.module} · {m.trail.line(effect.lines[0])}</span>}
      {chain && (
        <>
          <span className="path">{source}</span>
          <span className="effect-chain" aria-label={m.trail.chain}>{chain.join(" → ")}</span>
          {extra && <span className="path">{extra}</span>}
        </>
      )}
    </button>
  )
}

export function TrailWorkspace({ walk, index, entry, active, onStep, closePanel }: Props) {
  const { steps, results, path } = walk
  const { groups, owner } = useMemo(() => foldsOf(walk), [walk])
  const [open, setOpen] = useState(new Set<number>())
  const [selected, setSelected] = useState<TrailResult | undefined>(results.length === 1 ? results[0] : undefined)
  const [pane, setPane] = useState<"steps" | "diagram">("diagram")
  const [position, setPosition] = useState<{ step: number; scroll: ScrollTarget }>({ step: 1, scroll: "start" })
  const visible = useMemo(() => visibleSteps(walk, owner, open), [walk, owner, open])
  const from = Math.max(0, Math.floor(visible.indexOf(position.step) / CANVAS_BUDGET) * CANVAS_BUDGET)
  const page = useMemo(() => visible.slice(from, from + CANVAS_BUDGET), [visible, from])
  const remaining = visible.length - from - page.length
  const diagram = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  const chain = useMemo(() => new Set(path ? page : selected ? stepChain(steps, selected.step) : []),
    [page, selected, path, steps])
  const byStep = useMemo(() => {
    const map = new Map<number, TrailResult[]>()
    for (const result of results) {
      const bucket = map.get(result.step)
      if (bucket) bucket.push(result)
      else map.set(result.step, [result])
    }
    return map
  }, [results])
  const resultNumber = useMemo(() => new Map(results.map((r, i) => [r, i])), [results])

  useLayoutEffect(() => {
    if (position.scroll === "start") {
      diagram.current?.scrollTo(0, 0)
      list.current?.scrollTo(0, 0)
      return
    }
    const options = { block: "nearest", inline: "nearest" } as const
    const anchor = `[data-anchor="${position.step}"]`
    if (position.scroll === "result") {
      // A single function's results can fill several screens. Keep the picker in place if it still has focus.
      const card = diagram.current?.querySelector<HTMLButtonElement>('.effect-node[aria-pressed="true"]')
      card?.scrollIntoView(options)
      if (!list.current?.clientWidth) card?.focus({ preventScroll: true })
      if (list.current?.contains(document.activeElement)) return
    } else diagram.current?.querySelector(anchor)?.scrollIntoView(options)
    list.current?.querySelector(anchor)?.scrollIntoView(options)
  }, [position, page])

  const jump = (step: number, scroll: ScrollTarget = "step") => {
    closePanel()
    const group = owner.get(step)
    if (group !== undefined && !open.has(group)) setOpen(new Set(open).add(group))
    setPosition({ step, scroll })
  }
  const pickResult = (result: TrailResult) => {
    setSelected(result)
    setPane("diagram")
    jump(result.step, "result")
  }
  const pickStep = (n: number) => {
    if (!chain.has(n)) setSelected(undefined)
    setPosition({ step: n, scroll: "step" })
    onStep(steps[n - 1].id, n, nextLine(walk, n, visible, selected))
  }
  const fold = (n: number) => {
    const group = groups.get(n)
    if (!group) return null
    const expanded = open.has(n)
    const toggle = () => {
      closePanel()
      const updated = new Set(open)
      if (expanded) {
        updated.delete(n)
        if (selected && owner.get(selected.step) === n) setSelected(undefined)
      } else updated.add(n)
      setOpen(updated)
      setPosition({ step: expanded ? n : group.first, scroll: "step" })
    }
    return (
      <button type="button" className="trail-fold" data-testid="trail-fold" aria-expanded={expanded} onClick={toggle}>
        {expanded ? m.trail.collapse(group.count) : group.secondary ? m.trail.hidden(group.count) : m.trail.withoutEffects(group.count)}
      </button>
    )
  }
  const pageButton = (back: boolean) => {
    if (!(back ? from : remaining)) return null
    const start = back ? from - CANVAS_BUDGET : from + CANVAS_BUDGET
    return (
      <button type="button" className="trail-page" data-testid={back ? "trail-previous" : "trail-more"}
        onClick={() => jump(visible[start], "start")}>
        {back ? `↑ ${m.trail.previous}` : `${m.trail.more(remaining)} ↓`}
      </button>
    )
  }
  const effect = (result: TrailResult, place: "node" | "inline" | "result", key: number) =>
    <EffectButton key={key} result={result} number={resultNumber.get(result)!} place={place}
      selected={result === selected} onSelect={() => pickResult(result)}
      file={index.nodeById.get(steps[result.step - 1].id)!.file} chain={place === "result" ? stepChain(steps, result.step) : undefined} />

  const row = (n: number, canvas: boolean) => {
    const step = steps[n - 1]
    const node = index.nodeById.get(step.id)!
    const location = `${node.file}:${node.startLine}`
    const description = stepDescription(node)
    const effects = byStep.get(n) ?? []
    const parent = step.parent
    const incoming = parent !== null && !page.includes(parent)
    const repeat = step.repeat
    return (
      <div className={canvas ? "trail-row" : "trail-item"} key={n} data-step={n} data-lit={chain.has(n)}
        data-active={active === n} style={canvas ? undefined : { paddingInlineStart: Math.min(6, step.depth) * 10 }}>
        <div className="trail-cell">
          <div className="trail-edge">
            {incoming && <button type="button" className="trail-reference" onClick={() => jump(parent)}>↑ {m.trail.step(parent)}</button>}
            <LinkLabel via={step.via} />
          </div>
          <button type="button" className="trail-step" data-testid={canvas ? "trail-node" : "trail-step"}
            data-anchor={n} data-id={step.id} aria-pressed={active === n} onClick={() => pickStep(n)}
            title={`${location}\n${displayName(node)}\n${description}`}>
            {canvas && <span className="trail-file">{location}</span>}
            <span className="trail-number" aria-label={m.trail.step(n)}>{n}</span>
            <span className="trail-name">{displayName(node)}</span>
            <span className="trail-description">{description}</span>
          </button>
          {repeat && <button type="button" className="trail-reference" onClick={() => jump(repeat)}>↪ {m.trail.repeat(repeat)}</button>}
          {step.cut && <span className="trail-warning">{m.trail.cut}</span>}
          {!canvas && effects.map((r, i) => effect(r, "inline", i))}
          {fold(n)}
        </div>
        {canvas && !!effects.length && <div className="trail-outputs">{effects.map((r, i) => effect(r, "node", i))}</div>}
      </div>
    )
  }

  if (path && !path.found) return <p className="notice" role="status">{path.truncated ? m.trail.pathLimit : m.trail.noPath}</p>
  return (
    <section className="trail" data-testid="trail" data-pane={pane} aria-label={path ? m.trail.path : m.trail.title}>
      <div className="trail-panes view-switch" role="group" aria-label={m.trail.title}>
        <button type="button" aria-pressed={pane === "steps"} onClick={() => setPane("steps")}>{m.trail.steps}</button>
        <button type="button" aria-pressed={pane === "diagram"} onClick={() => setPane("diagram")}>{m.trail.diagram}</button>
      </div>
      <div className="trail-columns">
        <div className="trail-list" data-testid="trail-list" ref={list}>
          <h2>{m.trail.steps}</h2>
          {pageButton(true)}
          {!from && fold(0)}
          {page.map(n => row(n, false))}
          {pageButton(false)}
          {!path && <div className="trail-results">
            <h2>{m.trail.results}</h2>
            {results.length ? results.map((r, i) => effect(r, "result", i)) : <p>{m.trail.empty}</p>}
          </div>}
        </div>
        <div className="trail-diagram" data-testid="trail-diagram" ref={diagram} tabIndex={0} role="region" aria-label={m.trail.diagram}>
          <div className="trail-map" data-outputs={page.some(n => byStep.has(n))}>
            <Connections page={page} steps={steps} chain={chain} result={selected ? resultNumber.get(selected)! : -1} />
            {pageButton(true)}
            {entry && <div className="trail-start">
              <div className="trail-entry" data-anchor={0} data-testid="trail-entry" title={`${entry.file}:${entry.line}`}>
                <span aria-hidden="true">◆</span> {entry.label}
              </div>
              {!from && fold(0)}
            </div>}
            {page.map(n => row(n, true))}
            {pageButton(false)}
            {!path && !results.length && <p className="trail-empty">{m.trail.empty}</p>}
          </div>
        </div>
      </div>
    </section>
  )
}
