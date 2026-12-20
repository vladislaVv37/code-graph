import { expect, test } from "vitest"
import { bringIntoView, keepCorner, keepWhole, readableFit, showsAll, type Rect, type View } from "../../web/src/viewport.js"

type Fit = ReturnType<typeof readableFit>
const expectFit = (got: Fit, x: number, y: number, zoom: number, whole: boolean) => {
  expect(got.viewport.x).toBeCloseTo(x, 6)
  expect(got.viewport.y).toBeCloseTo(y, 6)
  expect(got.viewport.zoom).toBeCloseTo(zoom, 6)
  expect(got.whole).toBe(whole)
}

test("a small graph keeps its natural size, in the middle of the window", () => {
  expectFit(readableFit({ x: 0, y: 0, width: 400, height: 200 }, 1000, 600), 300, 200, 1, true)
})

test("a graph that fits at a readable zoom is shown whole", () => {
  expectFit(readableFit({ x: 0, y: 0, width: 1360, height: 400 }, 1000, 600), 24, 160, 0.7, true)    // (1000 - 48) / 1360
})

test("a graph too big for a readable zoom opens at its start, at the readable zoom", () => {
  expectFit(readableFit({ x: 100, y: 50, width: 4000, height: 400 }, 1000, 600), -36, 150, 0.6, false)
  expectFit(readableFit({ x: 0, y: 0, width: 400, height: 4000 }, 1000, 600), 380, 24, 0.6, false)
})

test("with a focus the view is centred on it and never leaves the graph", () => {
  const content = { x: 100, y: 50, width: 4000, height: 400 }
  expectFit(readableFit(content, 1000, 600, { x: 2100, y: 250, width: 150, height: 30 }), -805, 150, 0.6, false)
  expectFit(readableFit(content, 1000, 600, { x: 100, y: 50, width: 150, height: 30 }), -36, 150, 0.6, false)       // near the start
  expectFit(readableFit(content, 1000, 600, { x: 3950, y: 50, width: 150, height: 30 }), -1484, 150, 0.6, false)    // near the end
})

test("a window without room gives the start at zoom 1", () => {
  expectFit(readableFit({ x: 100, y: 50, width: 4000, height: 400 }, 0, 0), -76, -26, 1, true)
})

test("keeping a corner in place moves the view by the shift of the corner, at the same zoom", () => {
  // on the screen the corner is at 300 * 0.5 + 100 = 250 and 200 * 0.5 + 40 = 140; it must stay there after it moves to (260, 230)
  expect(keepCorner({ x: 100, y: 40, zoom: 0.5 }, { x: 300, y: 200 }, { x: 260, y: 230 })).toEqual({ x: 120, y: 25, zoom: 0.5 })
  expect(keepCorner({ x: -30, y: 8, zoom: 2 }, { x: 10, y: 10 }, { x: 10, y: 10 })).toEqual({ x: -30, y: 8, zoom: 2 })
})

test("a view shows everything only when the whole graph lies inside the window", () => {
  const content = { x: 100, y: 50, width: 800, height: 400 }
  expect(showsAll({ x: 0, y: 0, zoom: 1 }, content, 1000, 600)).toBe(true)         // 100..900 by 50..450
  expect(showsAll({ x: 150, y: 0, zoom: 1 }, content, 1000, 600)).toBe(false)      // the right edge stands at 1050
  expect(showsAll({ x: -101, y: 0, zoom: 1 }, content, 1000, 600)).toBe(false)     // the left edge stands at -1
  expect(showsAll({ x: 0, y: 0, zoom: 1.5 }, content, 1000, 600)).toBe(false)      // 150..1350
  expect(showsAll({ x: 0, y: 0, zoom: 0.5 }, content, 1000, 600)).toBe(true)
  const wide = { ...content, width: 4000 }
  const small = readableFit(content, 1000, 600), big = readableFit(wide, 1000, 600)
  expect([small.whole, showsAll(small.viewport, content, 1000, 600)]).toEqual([true, true])
  expect([big.whole, showsAll(big.viewport, wide, 1000, 600)]).toEqual([false, false])
})

test("the smallest shift that brings a box into the window", () => {
  const view = { x: 0, y: 0, zoom: 1 }
  expect(bringIntoView(view, { x: 100, y: 100, width: 200, height: 50 }, 1000, 600)).toBe(view)        // in sight: nothing moves
  expect(bringIntoView(view, { x: 900, y: 100, width: 200, height: 50 }, 1000, 600)).toEqual({ x: -124, y: 0, zoom: 1 })   // right edge 1100 -> 976
  expect(bringIntoView(view, { x: -50, y: 100, width: 200, height: 50 }, 1000, 600)).toEqual({ x: 74, y: 0, zoom: 1 })     // left edge -50 -> 24
  expect(bringIntoView(view, { x: 100, y: 580, width: 200, height: 50 }, 1000, 600)).toEqual({ x: 0, y: -54, zoom: 1 })    // bottom 630 -> 576
  expect(bringIntoView({ x: 10, y: 20, zoom: 0.5 }, { x: 2000, y: 100, width: 200, height: 50 }, 1000, 600))
    .toEqual({ x: -124, y: 20, zoom: 0.5 })                                                            // right edge 10 + 2200 * 0.5 = 1110 -> 976
  expect(bringIntoView(view, { x: 500, y: 100, width: 2000, height: 50 }, 1000, 600)).toEqual({ x: -476, y: 0, zoom: 1 })  // wider than the window: its start at the margin
})

test("a canvas that changes its size keeps the whole graph in sight when it fits", () => {
  const content = { x: 0, y: 0, width: 600, height: 300 }
  const view = { x: 340, y: 100, zoom: 1 }                                                   // the content at 340..940 on the screen
  expect(keepWhole(view, content, 840, 696)).toEqual({ x: 216, y: 100, zoom: 1 })            // a narrower window: right edge 940 -> 816
  expect(keepWhole(view, content, 1280, 696)).toBe(view)                                     // inside already: nothing moves
  expect(keepWhole(view, { ...content, width: 800 }, 840, 696)).toBe(view)                   // 800 px do not fit between the margins of 840
  expect(keepWhole(view, { ...content, height: 700 }, 1280, 696)).toBe(view)                 // too high for the window
  expect(keepWhole({ x: 700, y: 50, zoom: 0.5 }, { x: 0, y: 0, width: 1000, height: 400 }, 840, 696)).toEqual({ x: 316, y: 50, zoom: 0.5 })
  expect(keepWhole({ x: -200, y: -150, zoom: 1 }, content, 1280, 696)).toEqual({ x: 24, y: 24, zoom: 1 })   // moved out by hand, and it fits: back inside
})

test("a box brought into the window does not end under the map", () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const corner = { width: 215, height: 165 }                    // of a 1000 x 600 window: from x 785 and from y 435
  const into = (box: Rect, from: View = view) => bringIntoView(from, box, 1000, 600, corner)
  expect(into({ x: 100, y: 500, width: 200, height: 50 })).toBe(view)                               // to the left of the corner
  expect(into({ x: 700, y: 100, width: 200, height: 50 })).toBe(view)                               // above it
  expect(into({ x: 700, y: 480, width: 200, height: 50 })).toEqual({ x: 0, y: -119, zoom: 1 })      // up by 119 (bottom 530 -> 411), not left by 139
  expect(into({ x: 600, y: 520, width: 200, height: 50 })).toEqual({ x: -39, y: 0, zoom: 1 })       // left by 39 (right edge 800 -> 761), not up by 159
  expect(into({ x: 700, y: 500, width: 200, height: 50 })).toEqual({ x: 0, y: -139, zoom: 1 })      // two equal shifts: upwards
  expect(into({ x: 900, y: 580, width: 200, height: 50 })).toEqual({ x: -124, y: -219, zoom: 1 })   // into the window first (-124, -54), then up by 165
  expect(into({ x: 1500, y: 900, width: 200, height: 100 }, { x: 10, y: 20, zoom: 0.5 }))
    .toEqual({ x: -89, y: 20, zoom: 0.5 })                                                          // on the screen 760..860 by 470..520: left by 99, not up by 109
  expect(into({ x: 100, y: 500, width: 800, height: 50 })).toEqual({ x: 0, y: -139, zoom: 1 })      // to the left its start would leave the window: upwards
  expect(into({ x: 30, y: 30, width: 900, height: 540 })).toBe(view)                                // neither can be taken: it stays
  expect(bringIntoView(view, { x: 700, y: 500, width: 200, height: 50 }, 1000, 600)).toBe(view)     // without a corner: as before
})
