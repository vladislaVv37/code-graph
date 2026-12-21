import { readFileSync } from "node:fs"
import { expect, test } from "vitest"

const css = readFileSync("web/src/styles.css", "utf8")
const color = (name: string) => { const hit = new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(css); if (!hit) throw new Error(`--${name} is not a six-digit colour`); return hit[1] }
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
const luminance = (hex: string) => { const [r, g, b] = channels(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
const lab = (hex: string) => {
  const [r, g, b] = channels(hex)
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)
  const [x, y, z] = [(0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047, 0.2126729 * r + 0.7151522 * g + 0.072175 * b, (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883].map(f)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const distance = (a: string, b: string) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]))

test("the colours of the statuses read on the canvas and are told apart from each other, from the target and from the signal", () => {
  const names = ["added", "changed", "alert", "mark", "signal"]
  for (const name of names.slice(0, 3)) expect(contrast(color(name), color("paper")), name).toBeGreaterThanOrEqual(4.5)
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    expect(distance(color(names[i]), color(names[j])), `${names[i]} and ${names[j]}`).toBeGreaterThanOrEqual(30)
  }
})
