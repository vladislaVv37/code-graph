// The automatic fit of the canvas and the moves of its view. A plain module: no React and no DOM, so the tests load it in Node.

export interface Rect { x: number; y: number; width: number; height: number }
export interface View { x: number; y: number; zoom: number }      // the same fields as React Flow's Viewport
export const READABLE_ZOOM = 0.6                                   // an automatic fit never zooms out further
export const FIT_MAX_ZOOM = 1                                      // a small graph keeps its natural size
export const FIT_MARGIN = 24                                       // px of the window left free on every side

export interface Size { width: number; height: number }
/** The map of the whole graph in the bottom right corner of the canvas: its size and its distance from the two edges. */
export const MAP_WIDTH = 200
export const MAP_HEIGHT = 150
export const MAP_MARGIN = 15
/** What the map covers of the window: its box and the margin between it and the right and bottom edges. */
export const MAP_CORNER: Size = { width: MAP_WIDTH + MAP_MARGIN, height: MAP_HEIGHT + MAP_MARGIN }

/**
 * The translation of one axis: the content centred when it fits between the margins; otherwise its start at the
 * margin, or with a focus the focus centred, moved back so that nothing before the start or past the end shows.
 */
function axis(start: number, size: number, window: number, zoom: number, focusStart?: number, focusSize?: number): number {
  if (size * zoom <= window - 2 * FIT_MARGIN) return window / 2 - (start + size / 2) * zoom
  const atStart = FIT_MARGIN - start * zoom                       // the content's start at the start margin
  if (focusStart === undefined || focusSize === undefined) return atStart
  const atEnd = window - FIT_MARGIN - (start + size) * zoom       // the content's end at the end margin
  const centred = window / 2 - (focusStart + focusSize / 2) * zoom
  return Math.min(atStart, Math.max(atEnd, centred))
}

/** The first view of a content box in a window of `width` x `height`; `whole` tells whether all of it shows. */
export function readableFit(content: Rect, width: number, height: number, focus?: Rect): { viewport: View; whole: boolean } {
  if (width <= 2 * FIT_MARGIN || height <= 2 * FIT_MARGIN) {
    return { viewport: { x: FIT_MARGIN - content.x, y: FIT_MARGIN - content.y, zoom: 1 }, whole: true }
  }
  const all = Math.min((width - 2 * FIT_MARGIN) / content.width, (height - 2 * FIT_MARGIN) / content.height)
  const zoom = Math.max(READABLE_ZOOM, Math.min(FIT_MAX_ZOOM, all))
  return {
    viewport: {
      x: axis(content.x, content.width, width, zoom, focus?.x, focus?.width),
      y: axis(content.y, content.height, height, zoom, focus?.y, focus?.height),
      zoom,
    },
    whole: all >= READABLE_ZOOM,
  }
}

const SLACK = 0.5                                                  // px: a box that touches the edge of the window is inside

/** True when the whole content box lies inside the window at this view (half a pixel of slack). */
export function showsAll(view: View, content: Rect, width: number, height: number): boolean {
  const left = content.x * view.zoom + view.x, top = content.y * view.zoom + view.y
  return left >= -SLACK && top >= -SLACK
    && left + content.width * view.zoom <= width + SLACK && top + content.height * view.zoom <= height + SLACK
}

/** The shift of one axis that brings [start, start + size) of the screen inside [FIT_MARGIN, window - FIT_MARGIN]. */
function shiftInto(start: number, size: number, window: number): number {
  if (size > window - 2 * FIT_MARGIN) return FIT_MARGIN - start           // larger than the room: its start at the margin
  if (start < FIT_MARGIN) return FIT_MARGIN - start
  if (start + size > window - FIT_MARGIN) return window - FIT_MARGIN - (start + size)
  return 0
}

/** Where the box stands on the screen at this view. */
const onScreen = (view: View, box: Rect): Rect =>
  ({ x: box.x * view.zoom + view.x, y: box.y * view.zoom + view.y, width: box.width * view.zoom, height: box.height * view.zoom })

/**
 * The view, at the same zoom, after the smallest shift that puts the box inside the window with FIT_MARGIN on every
 * side. On an axis where the box is larger than the window less the margins, its start stands at the margin. The
 * same view object when nothing has to move.
 * With `corner` (the size of what lies over the bottom right corner of the window), a box that the first step
 * leaves under it is moved on by the smaller of two shifts: to the left, until its right edge is FIT_MARGIN before
 * the corner, or up, until its bottom edge is FIT_MARGIN above it. A shift that would put the start of the box
 * before the margin of the window is not taken; of two equal shifts the one upwards is taken; when neither can be
 * taken, the box stays where the first step put it.
 */
export function bringIntoView(view: View, box: Rect, width: number, height: number, corner?: Size): View {
  const at = onScreen(view, box)
  const dx = shiftInto(at.x, at.width, width)
  const dy = shiftInto(at.y, at.height, height)
  const inside = dx === 0 && dy === 0 ? view : { x: view.x + dx, y: view.y + dy, zoom: view.zoom }
  if (!corner) return inside

  const left = at.x + dx, top = at.y + dy, right = left + at.width, bottom = top + at.height
  const cornerX = width - corner.width, cornerY = height - corner.height
  if (right <= cornerX || bottom <= cornerY) return inside                  // not under the corner
  const toLeft = cornerX - FIT_MARGIN - right                                // both negative: the box moves left or up
  const upward = cornerY - FIT_MARGIN - bottom
  const leftOk = left + toLeft >= FIT_MARGIN, upOk = top + upward >= FIT_MARGIN
  if (upOk && (!leftOk || -upward <= -toLeft)) return { ...inside, y: inside.y + upward }
  if (leftOk) return { ...inside, x: inside.x + toLeft }
  return inside
}

/**
 * The view after the window of the canvas changed its size. When the whole content fits the new window at the same
 * zoom, between the margins, the smallest shift that puts it inside (`bringIntoView` of the content box). Otherwise
 * the view as it is (the same object).
 */
export function keepWhole(view: View, content: Rect, width: number, height: number): View {
  const fits = content.width * view.zoom <= width - 2 * FIT_MARGIN && content.height * view.zoom <= height - 2 * FIT_MARGIN
  return fits ? bringIntoView(view, content, width, height) : view
}

/**
 * The view, at the same zoom, in which a corner that moved from `before` to `after` (canvas coordinates) stays where
 * it is in the window.
 */
export function keepCorner(view: View, before: Pick<Rect, "x" | "y">, after: Pick<Rect, "x" | "y">): View {
  return { x: view.x + (before.x - after.x) * view.zoom, y: view.y + (before.y - after.y) * view.zoom, zoom: view.zoom }
}
