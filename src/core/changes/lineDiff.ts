export const LINE_DIFF_LIMIT = 1500
export interface DiffLine { kind: "same" | "added" | "removed"; text: string; before?: number; after?: number }   // 1-based numbers in the two texts

function lines(text: string): string[] {
  if (text === "") return []
  const parts = text.split(/\r?\n/, LINE_DIFF_LIMIT + 2)
  if (parts[parts.length - 1] === "") parts.pop()
  return parts
}

/** The lines of both texts in reading order: a removed block before the added block that replaced it. null: one text has more lines than LINE_DIFF_LIMIT. */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = lines(before), b = lines(after)
  if (a.length > LINE_DIFF_LIMIT || b.length > LINE_DIFF_LIMIT) return null

  // Length of the longest common subsequence of the two suffixes at (i, j).
  const width = b.length + 1
  const common = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const at = i * width + j
      common[at] = a[i] === b[j] ? 1 + common[at + width + 1] : Math.max(common[at + width], common[at + 1])
    }
  }

  const result: DiffLine[] = []
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    const at = i * width + j
    if (i < a.length && j < b.length && a[i] === b[j]) {
      result.push({ kind: "same", text: a[i], before: i + 1, after: j + 1 })
      i++
      j++
    } else if (i < a.length && (j === b.length || common[at + width] >= common[at + 1])) {
      // On ties, show the lines that were replaced before their replacements.
      result.push({ kind: "removed", text: a[i], before: i + 1 })
      i++
    } else {
      result.push({ kind: "added", text: b[j], after: j + 1 })
      j++
    }
  }
  return result
}
