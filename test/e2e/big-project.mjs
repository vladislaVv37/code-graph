// A generated project over the canvas budget for the browser tests: 163 source files, a package.json and a
// codegraph.config.json.
//   chain/m0.js … m19.js     n0 … n399, twenty per file; n<i> calls n<i+1>, n399 calls nothing
//   wide/core.js             core
//   wide/callers/c0.js … c39 caller<i> calls core
//   bigfile/big.js           f0 … f199: f0 calls h0, h1, h2 and f199; f<i> calls f<i+1> for every odd i from 1 to 149
//   bigfile/h.js             h0, h1, h2
//   lib/l0.js … l99.js       l<i>, no calls
//   codegraph.config.json    one custom entry point, "worker", on n399 in chain/m19.js
// The project has no entry point of its own, and big.spec.ts picks one in the search: that is what the config file is
// for. n399 calls nothing, so the entry point leads to no other function, and only a selection that holds n399 (the
// function, its file chain/m19.js, the folder chain) has it in its blast radius; big.spec.ts selects the folder chain in
// one test.
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const range = (n) => Array.from({ length: n }, (_, i) => i)
const names = (prefix, from, count) => range(count).map((i) => `${prefix}${from + i}`)

/** The files of the project: path -> text. */
function projectFiles() {
  const files = {
    "package.json": '{ "name": "big", "private": true }\n',
    "codegraph.config.json":
      JSON.stringify({ entryPoints: [{ file: "chain/m19.js", function: "n399", label: "worker" }] }, null, 2) + "\n",
  }

  for (const k of range(20)) {
    const first = k * 20
    const lines = []
    if (k < 19) lines.push(`const { n${first + 20} } = require("./m${k + 1}")`)
    for (const id of range(20).map((i) => first + i)) lines.push(`function n${id}() { ${id === 399 ? "" : `n${id + 1}() `}}`)
    lines.push(`module.exports = { ${names("n", first, 20).join(", ")} }`)
    files[`chain/m${k}.js`] = lines.join("\n") + "\n"
  }

  files["wide/core.js"] = "function core() { return 1 }\nmodule.exports = { core }\n"
  for (const i of range(40)) {
    files[`wide/callers/c${i}.js`] =
      `const { core } = require("../core")\nfunction caller${i}() { return core() }\nmodule.exports = { caller${i} }\n`
  }

  const big = [`const { h0, h1, h2 } = require("./h")`]
  for (const i of range(200)) {
    const calls = i === 0 ? "h0(); h1(); h2(); f199() " : i % 2 === 1 && i <= 149 ? `f${i + 1}() ` : ""
    big.push(`function f${i}() { ${calls}}`)
  }
  big.push(`module.exports = { ${names("f", 0, 200).join(", ")} }`)
  files["bigfile/big.js"] = big.join("\n") + "\n"
  files["bigfile/h.js"] = "function h0() {}\nfunction h1() {}\nfunction h2() {}\nmodule.exports = { h0, h1, h2 }\n"

  for (const i of range(100)) files[`lib/l${i}.js`] = `function l${i}() { return ${i} }\nmodule.exports = { l${i} }\n`
  return files
}

/** Writes the generated project into `dir` (removed first when it exists). */
export function makeBigProject(dir) {
  rmSync(dir, { recursive: true, force: true })
  for (const [path, text] of Object.entries(projectFiles())) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}
