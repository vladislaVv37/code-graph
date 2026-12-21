/** A self-correctable request. Keep diagnostics in the same single JSON block as successful results. */
export class ToolProblem extends Error {
  constructor(message: string, readonly details: Record<string, unknown> = {}, readonly acknowledge?: string) { super(message) }
}

/** Avoid cutting a non-BMP character in half. */
export function short(s: string): string {
  if (s.length <= 200) return s
  return s.slice(0, 199).replace(/[\uD800-\uDBFF]$/, "") + "…"
}
