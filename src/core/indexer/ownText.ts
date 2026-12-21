import { createHash } from "node:crypto"
import ts from "typescript"

export type Range = readonly [start: number, end: number]

/** Length of the line break at `i` (`\n` or `\r\n`), 0 when there is none. */
const lineBreakAt = (text: string, i: number): number =>
  text[i] === "\n" ? 1 : text[i] === "\r" && text[i + 1] === "\n" ? 2 : 0

const isSpaceOrTab = (c: string | undefined) => c === " " || c === "\t"

/**
 * The part of `text` that goes away with a nested thing. `pos` is where the thing's leading trivia begins (the end of
 * the token before it), `start` its first token, `end` its end, `floor` the start of the container.
 */
export function cutRange(text: string, pos: number, start: number, end: number, floor: number): Range {
  // A comment after the previous token on its line belongs to that line; whatever follows the line break is the thing's.
  let from = pos
  if (pos > 0) {
    // A newline inside a trailing block comment cannot separate two declarations.
    for (const comment of ts.getTrailingCommentRanges(text, pos) ?? []) {
      if (comment.end <= start && text.slice(comment.pos, comment.end).includes("\n")) from = comment.end
    }
    for (let i = from; i < start; i++) {
      if (lineBreakAt(text, i)) { from = i; break }
    }
  } else from = 0
  from = Math.max(from, floor)

  let to = end
  let i = to
  while (isSpaceOrTab(text[i])) i++
  if (text[i] === ",") to = i + 1
  // The rest of the thing's line goes too when nothing but spaces and comments closed on that line stand on it.
  i = to
  for (;;) {
    while (isSpaceOrTab(text[i])) i++
    if (i >= text.length || lineBreakAt(text, i)) { to = i; break }
    if (text.startsWith("//", i)) {
      while (i < text.length && !lineBreakAt(text, i)) i++
      continue
    }
    if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2)
      const lineEnd = text.indexOf("\n", i + 2)
      if (close === -1 || (lineEnd !== -1 && lineEnd < close)) break
      i = close + 2
      continue
    }
    break
  }
  return [from, to]
}

/** The characters of `\s`: white space and line terminators. */
function isWhite(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
    || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
}
const SPACE = 32, TAB = 9, COMMA = 44
/** The closing bracket of an opening one (`{`, `[`, `(`), as a character code; 0 for any other character. */
const closingOf = (c: number) => (c === 123 ? 125 : c === 91 ? 93 : c === 40 ? 41 : 0)

/**
 * Text with the literal ranges that lie in it, flat: `[start0, end0, start1, end1, …]`, sorted and not overlapping.
 * Each step of the normalisation reads one and gives the next; no step keeps a flag per character.
 */
interface Marked { s: string; lits: number[] }

/** Index of the first literal (counted in pairs) that ends after `i`. */
function firstEndingAfter(lits: readonly number[], i: number): number {
  let lo = 0, hi = lits.length >> 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lits[2 * mid + 1] <= i) lo = mid + 1
    else hi = mid
  }
  return lo
}
/** True when a character of [from, to) stands inside a literal. */
function touchesLiteral(lits: readonly number[], from: number, to: number): boolean {
  const k = firstEndingAfter(lits, from)
  return 2 * k < lits.length && lits[2 * k] < to
}
const inLiteral = (lits: readonly number[], i: number) => touchesLiteral(lits, i, i + 1)

/** First index at or after `i` that holds no white space; `s.length` when there is none. */
function skipWhiteForward(s: string, i: number): number {
  while (i < s.length && isWhite(s.charCodeAt(i))) i++
  return i
}
/** Last index at or before `i` that holds no white space; -1 when there is none. */
function skipWhiteBack(s: string, i: number): number {
  while (i >= 0 && isWhite(s.charCodeAt(i))) i--
  return i
}

/** Takes out the ranges `drops` (flat, sorted, not overlapping) and moves the literal ranges with the text. */
function without(m: Marked, drops: number[]): Marked {
  if (drops.length === 0) return m
  let s = ""
  let at = 0
  for (let d = 0; d < drops.length; d += 2) {
    s += m.s.slice(at, drops[d])
    at = drops[d + 1]
  }
  s += m.s.slice(at)
  // the literal ends only grow, so one sweep over the drops maps them all
  const lits: number[] = []
  let d = 0, removed = 0
  const map = (p: number) => {
    while (d < drops.length && drops[d + 1] <= p) { removed += drops[d + 1] - drops[d]; d += 2 }
    return p - removed - (d < drops.length && drops[d] < p ? p - drops[d] : 0)
  }
  for (let k = 0; k < m.lits.length; k += 2) {
    const from = map(m.lits[k]), to = map(m.lits[k + 1])
    if (to > from) lits.push(from, to)
  }
  return { s, lits }
}

/**
 * The own text of a node: text[start, end) without the cuts, normalised (see the rules).
 * `literals` are sorted by their start and do not overlap; inside them nothing is normalised.
 */
export function ownText(text: string, start: number, end: number, cuts: readonly Range[], literals: readonly Range[]): string {
  const kept: Range[] = []
  let at = start
  for (const [from, to] of [...cuts].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (from > at) kept.push([at, Math.min(from, end)])
    at = Math.max(at, to)
    if (at >= end) break
  }
  if (at < end) kept.push([at, end])

  let s = ""
  const lits: number[] = []
  for (const [from, to] of kept) {
    const offset = s.length - from
    let lo = 0, hi = literals.length   // the first literal that ends after `from`
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (literals[mid][1] <= from) lo = mid + 1
      else hi = mid
    }
    for (; lo < literals.length && literals[lo][0] < to; lo++) {
      const a = Math.max(literals[lo][0], from), b = Math.min(literals[lo][1], to)
      if (b > a) lits.push(a + offset, b + offset)
    }
    s += text.slice(from, to)
  }
  let m: Marked = { s, lits }

  // "\r\n" reads as "\n" everywhere, inside literals too
  const crlf: number[] = []
  for (let i = m.s.indexOf("\r\n"); i !== -1; i = m.s.indexOf("\r\n", i + 1)) crlf.push(i, i + 1)
  m = without(m, crlf)

  // a line of spaces and tabs goes with the line break after it
  const blank: number[] = []
  for (let ls = 0; ls <= m.s.length;) {
    let le = m.s.indexOf("\n", ls)
    if (le === -1) le = m.s.length
    let onlySpace = true
    for (let i = ls; i < le && onlySpace; i++) {
      const c = m.s.charCodeAt(i)
      onlySpace = c === SPACE || c === TAB
    }
    const to = Math.min(le + 1, m.s.length)
    if (onlySpace && to > ls && !touchesLiteral(m.lits, ls, to)) blank.push(ls, to)
    ls = le + 1
  }
  m = without(m, blank)

  // a comma before a closing bracket, unless it marks a hole: `[1, , ]`, `[,]`
  const commas: number[] = []
  for (let i = m.s.indexOf(","); i !== -1; i = m.s.indexOf(",", i + 1)) {
    if (inLiteral(m.lits, i)) continue
    const j = skipWhiteForward(m.s, i + 1)
    if (j >= m.s.length || touchesLiteral(m.lits, i + 1, j + 1)) continue
    const next = m.s[j]
    if (next !== "}" && next !== "]" && next !== ")") continue
    const k = skipWhiteBack(m.s, i - 1)
    if (k >= 0 && !touchesLiteral(m.lits, k, i)) {
      const c = m.s.charCodeAt(k)
      if (c === COMMA || closingOf(c) !== 0) continue
    }
    commas.push(i, i + 1)
  }
  m = without(m, commas)

  // the white space inside an empty pair of brackets
  const inside: number[] = []
  for (let i = 0; i < m.s.length; i++) {
    const close = closingOf(m.s.charCodeAt(i))
    if (close === 0 || inLiteral(m.lits, i)) continue
    const j = skipWhiteForward(m.s, i + 1)
    if (j > i + 1 && j < m.s.length && m.s.charCodeAt(j) === close && !touchesLiteral(m.lits, i + 1, j + 1)) inside.push(i + 1, j)
  }
  m = without(m, inside)

  return m.s.trim()
}

/** sha1 of the own text, hex. */
export function hashOwnText(own: string): string {
  return createHash("sha1").update(own, "utf8").digest("hex")
}
