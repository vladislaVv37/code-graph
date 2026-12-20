import { createHash } from "node:crypto"
import ts from "typescript"

const MAX_SIGNATURE = 200

/** One line: every run of whitespace (line breaks included) becomes one space. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim()
const clip = (s: string) => (s.length <= MAX_SIGNATURE ? s : `${s.slice(0, MAX_SIGNATURE - 1)}…`)
const hasModifier = (n: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === kind)

export const isStaticMember = (n: ts.Node) => hasModifier(n, ts.SyntaxKind.StaticKeyword)

/** `[async ][static ][get |set ]<name>(<parameters as written>)[: <result type>]`. */
export function functionSignature(sf: ts.SourceFile, name: string, fn: ts.SignatureDeclaration, isStatic = false): string {
  const isAsync = hasModifier(fn, ts.SyntaxKind.AsyncKeyword)
  const accessor = ts.isGetAccessorDeclaration(fn) ? "get " : ts.isSetAccessorDeclaration(fn) ? "set " : ""
  const params = fn.parameters.map((p) => p.getText(sf)).join(", ")
  const result = fn.type ? `: ${fn.type.getText(sf)}` : ""
  return clip(oneLine(`${isAsync ? "async " : ""}${isStatic ? "static " : ""}${accessor}${name}(${params})${result}`))
}

export const classSignature = (name: string) => clip(oneLine(`class ${name}`))

/** A sentence ends at a period followed by a space, or at the end of the line. */
function firstSentence(line: string): string | undefined {
  const dot = line.indexOf(". ")
  const sentence = (dot === -1 ? line : line.slice(0, dot + 1)).trim()
  return sentence === "" ? undefined : sentence
}

const lineOf = (sf: ts.SourceFile, pos: number) => sf.getLineAndCharacterOfPosition(pos).line

/**
 * First sentence of the JSDoc before `node`, else of the block of line comments directly above it.
 * Never contains "\r": lines are split on any line break first.
 */
export function leadingDoc(sf: ts.SourceFile, node: ts.Node): string | undefined {
  const text = sf.text
  const ranges = ts.getLeadingCommentRanges(text, node.pos) ?? []
  const jsdoc = [...ranges].reverse().find((r) =>
    r.kind === ts.SyntaxKind.MultiLineCommentTrivia && text.startsWith("/**", r.pos) && r.end - r.pos > 4)
  if (jsdoc) {
    const lines = text.slice(jsdoc.pos + 3, jsdoc.end - 2).split(/\r\n|\r|\n/)
      .map((l) => l.replace(/^\s*\*?/, "").trim())
    const first = lines.find((l) => l !== "")
    return first === undefined || first.startsWith("@") ? undefined : firstSentence(first)
  }
  const block: string[] = []
  let below = lineOf(sf, node.getStart(sf))
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i]
    if (r.kind !== ts.SyntaxKind.SingleLineCommentTrivia || lineOf(sf, r.pos) !== below - 1) break
    block.unshift(text.slice(r.pos + 2, r.end).replace(/\r/g, "").trim())
    below--
  }
  const first = block.find((l) => l !== "")
  return first === undefined ? undefined : firstSentence(first)
}

/** sha1 of text[start, end) without the cut ranges (sorted, not overlapping), with "\r\n" read as "\n". */
export function textHash(text: string, start: number, end: number, cuts: [number, number][]): string {
  let kept = ""
  let at = start
  for (const [from, to] of cuts) {
    kept += text.slice(at, from)
    at = to
  }
  kept += text.slice(at, end)
  return createHash("sha1").update(kept.replace(/\r\n/g, "\n"), "utf8").digest("hex")
}
