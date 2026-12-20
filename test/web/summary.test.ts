import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { buildIndex } from "../../src/core/graph/index.js"
import { Summary } from "../../web/src/panels/Summary.js"
import { buildCanvas, initialState } from "../../web/src/state.js"
import { makeGraph } from "../core/helpers/graph.js"

// one file big.js with the functions f0 … f199
const bigFileNodes = Array.from({ length: 200 }, (_, i) => `big.js#f${i}`)
const bigFile = buildIndex(makeGraph({ nodes: bigFileNodes, edges: [] }))

/** The opening tag of the button "Show full beam" in the summary of the first `count` functions. */
function beamButton(count: number): string {
  const radius = buildCanvas(bigFile, { ...initialState, selection: bigFileNodes.slice(0, count) }).radius!
  const html = renderToStaticMarkup(
    createElement(Summary, { label: "big.js", radius, sureOnly: false, onSureOnly() {}, onBeam() {} }))
  return html.match(/<button[^>]*data-testid="btn-beam"[^>]*>/)![0]
}

test("the button of the full beam is active for a selection within the budget", () => {
  expect(beamButton(40)).not.toMatch(/disabled|title=/)
})

test("over the budget the button of the full beam is disabled and its title says how many nodes to select", () => {
  const button = beamButton(41)
  expect(button).toMatch(/\bdisabled=""/)
  expect(button).toContain('title="Select up to 40 nodes to show a full beam (41 selected)"')
})
