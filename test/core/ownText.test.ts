import ts from "typescript"
import { expect, test } from "vitest"
import { cutRange, ownText } from "../../src/core/indexer/ownText.js"

/**
 * Own text of `text` where every `«…»` span is a nested thing. `pos` of a thing is the end of the token before it,
 * as in the compiler's tree: a comment is not a token, so the comments above a thing lie between `pos` and its start.
 */
function own(marked: string, literals: (text: string) => [number, number][] = () => []): string {
  const cuts: [number, number][] = []
  let text = ""
  for (const part of marked.split(/(«[^»]*»)/)) {
    if (!part.startsWith("«")) { text += part; continue }
    const start = text.length
    text += part.slice(1, -1)
    cuts.push([start, text.length])
  }
  const prevTokenEnd = (start: number) => {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text)
    let end = 0
    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken && scanner.getTokenStart() < start) end = scanner.getTokenEnd()
    return end
  }
  const ranges = cuts.map(([s, e]) => cutRange(text, prevTokenEnd(s), s, e, 0))
  return ownText(text, 0, text.length, ranges, literals(text))
}

test("a nested thing goes with the comments above it and the blank lines around it", () => {
  const without = "function outer() {\n  const a = 1\n  return a\n}"
  expect(own("function outer() {\n  const a = 1\n\n  // about inner\n  «function inner() { return 2 }»\n\n  return a\n}")).toBe(without)
  expect(own("function outer() {\r\n  const a = 1\r\n\r\n  // about inner\r\n  «function inner() { return 2 }»\r\n\r\n  return a\r\n}")).toBe(without)
  expect(own(without)).toBe(without)
})

test("a comment at the end of the previous line stays; a comment at the end of the thing's line goes", () => {
  expect(own("a() // keep\n«function f() {}» // drop\nb()")).toBe("a() // keep\nb()")
})

test("a trailing block comment spanning lines stays whole before a nested declaration", () => {
  const code = "a() /* first\n second */"
  expect(own(code + "\n/** describes f */\n«function f() {}»\nb()")).toBe(code + "\nb()")
  expect(own(code + " «function f() {}»\nb()")).toBe(code + "\nb()")
  expect(own("a()\r\n/* first\r\n second */\r\n«function f() {}»\r\nb()")).toBe("a()\nb()")
})

test("an empty pair of brackets reads the same however it is spaced", () => {
  for (const text of ["class A {}", "class A { }", "class A {\n}", "class A {\n  «m() {}»\n}", "class A { «m() {}» }", "class A {\n  // doc\n  «m() {}»\n\n  «n() {}»\n}"]) {
    expect(own(text)).toBe("class A {}")
  }
})

test("members of an object literal go with their comma; a trailing comma is not text", () => {
  for (const text of ["const api = { a: 1 }", "const api = { a: 1, }", "const api = { a: 1, «get() {}» }", "const api = { a: 1, «get() {}», }", "const api = { «get() {}», a: 1 }"]) {
    expect(own(text)).toBe("const api = { a: 1 }")
  }
  expect(own("const api = {\n  a: 1,\n  «get() {}»,\n}")).toBe(own("const api = {\n  a: 1\n}"))
})

test("a hole in an array is kept", () => {
  expect(own("x = [1, , ]")).not.toBe(own("x = [1, ]"))
  expect(own("x = [,]")).not.toBe(own("x = []"))
})

test("a thing on the line of the previous token is cut from that token", () => {
  expect(own("a(); «function f() {}» b()")).toBe("a(); b()")
})

test("line ends and blank lines are not text; spaces inside a line are", () => {
  expect(own("f(a,\r\n  b)\r\n\r\ng()")).toBe(own("f(a,\n  b)\ng()"))
  expect(own("f(a, b)")).not.toBe(own("f(a,  b)"))
})

test("inside a literal nothing is normalised", () => {
  const literal = (text: string): [number, number][] => [[text.indexOf("`"), text.lastIndexOf("`") + 1]]
  expect(own("x = `a\n\nb`", literal)).not.toBe(own("x = `a\nb`", literal))
  expect(own("x = `{ }`", literal)).toBe("x = `{ }`")
  expect(own("x = `a,\n]`", literal)).toBe("x = `a,\n]`")
})

test("at the start of a file the whole leading trivia goes with the first thing", () => {
  expect(own("«import a from \"a\"»\n\nrun()\n")).toBe("run()")
  expect(own("run()\n")).toBe("run()")
})
