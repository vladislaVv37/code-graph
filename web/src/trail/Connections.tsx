import { useId, useLayoutEffect, useRef, useState } from "react"
import type { TrailStep } from "../../../src/core/model.js"

interface Point { left: number; top: number; bottom: number; x: number; right: number }
interface Link { n: number; d: string; unsure: boolean; result?: number }

function draw(board: HTMLElement, steps: TrailStep[], page: number[]): Link[] {
  const origin = board.getBoundingClientRect()
  const anchors = new Map<number, Point>()
  for (const element of board.querySelectorAll<HTMLElement>("[data-anchor]")) {
    const rect = element.getBoundingClientRect()
    const left = rect.left - origin.left
    anchors.set(Number(element.dataset.anchor), {
      left, x: left + rect.width / 2, top: rect.top - origin.top, bottom: rect.bottom - origin.top, right: rect.right - origin.left,
    })
  }
  const links: Link[] = []
  const stacked = new Set<number>()
  for (const output of board.querySelectorAll<HTMLElement>(".effect-node")) {
    const rect = output.getBoundingClientRect()
    const n = Number(output.dataset.step), start = anchors.get(n)!
    const x = rect.left - origin.left - 3, y = rect.top - origin.top + rect.height / 2
    const sy = start.bottom - 28
    let d: string
    if (x <= start.right) {
      stacked.add(n)
      d = `M ${start.left + 12} ${start.bottom} V ${y - 6} q 0 6 6 6 H ${x}`
    } else {
      const half = (x - start.right) / 2
      const bend = y > sy ? 5 : -5
      d = Math.abs(y - sy) < 12 ? `M ${start.right} ${y} H ${x}`
        : `M ${start.right} ${sy} h ${half - 5} q 5 0 5 ${bend} V ${y - bend} q 0 ${bend} 5 ${bend} H ${x}`
    }
    links.push({ n, d, result: Number(output.dataset.result), unsure: false })
  }
  for (let i = 0; i < page.length; i++) {
    const n = page[i], step = steps[n - 1], parent = step.parent ?? 0
    const start = anchors.get(parent), end = anchors.get(n)
    if (!start || !end) continue // parent is on another page, or this is the starting function
    const sy = start.bottom, ey = end.top - 3
    let d = `M ${start.x} ${sy} V ${ey}`
    if (parent !== (page[i - 1] ?? 0) || stacked.has(parent)) {
      // Route siblings outside the frames. Linking consecutive rows would falsely show a call between siblings.
      const x = Math.min(start.left, end.left) - 12 - Math.max(0, 12 - step.depth) * 2.5
      const y = sy - 15
      d = `M ${start.left} ${y} H ${x + 7} q -7 0 -7 7 V ${ey - 17} q 0 7 7 7 H ${end.x - 7} q 7 0 7 7 V ${ey}`
    }
    links.push({ n, d, unsure: step.via?.certainty === "unsure" })
  }
  return links
}

/** Native scrolling keeps the cards and paths in the same coordinate system. Only resizes need new measurements. */
export function Connections({ steps, page, chain, result }: {
  steps: TrailStep[]; page: number[]; chain: Set<number>; result: number
}) {
  const marker = useId()
  const svg = useRef<SVGSVGElement>(null)
  const [links, setLinks] = useState<Link[]>([])
  useLayoutEffect(() => {
    const root = svg.current!.parentElement!
    const update = () => setLinks(draw(root, steps, page))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    for (const anchor of root.querySelectorAll("[data-anchor], .effect-node")) observer.observe(anchor)
    return () => observer.disconnect()
  }, [steps, page])
  const lit = (link: Link) => link.result === undefined ? chain.has(link.n) : link.result === result
  return (
    <svg ref={svg} className="trail-links" aria-hidden="true">
      <defs>
        {["normal", "lit"].map(tone => (
          <marker key={tone} id={marker + tone} viewBox="0 0 8 8" refX="6" refY="4" markerUnits="userSpaceOnUse"
            markerWidth="9" markerHeight="9" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 Z" fill={tone === "lit" ? "var(--signal)" : "var(--line)"} />
          </marker>
        ))}
      </defs>
      {[...links].sort((a, b) => Number(lit(a)) - Number(lit(b))).map(link => (
        <path key={link.result === undefined ? link.n : "effect" + link.result} d={link.d} fill="none"
          data-to={link.n} data-effect={link.result} data-unsure={link.unsure} data-lit={lit(link)}
          markerEnd={`url(#${marker}${lit(link) ? "lit" : "normal"})`} />
      ))}
    </svg>
  )
}
