// A consistency check of the index on a project: `node scripts/sample-check.mjs <project folder>`.
// It does not measure how much the tool finds: every sampled node comes from the tool's own output, so a function or
// a route that the tool missed is in no sample. What it can catch is a component that lost all its callers, which is
// what a regression of the JSX or wrapper rules looks like. A FAIL can also be a component that nothing in the code
// renders (dead code, a page a framework finds by file name, a story): read the listed ids before you call it a
// regression.
// Indexes the project with the built package (`npm run build` first) and prints a seeded sample of 20 function
// components, each with one answer: does it have a caller or an entry point. Then, for reading only: a seeded sample
// of 20 route handlers (they are taken from the routes the tool found, so each has an entry point by construction),
// the number of links and the number of `unlinkedReferences`. The result line and the exit code depend only on the
// sampled components: FAIL and 1 when one of them has neither a caller nor an entry point, SKIP and 0 when the
// project has no component to sample, PASS and 0 otherwise. Reads the project, writes nothing.
import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { buildIndex, byCode } from "../dist/core/graph/index.js"
import { indexProject } from "../dist/core/indexer/indexProject.js"

const SAMPLE_SIZE = 20
const SEED = 17

/** mulberry32: a small seeded generator, so that two runs draw the same sample. */
function generator(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Up to `size` ids drawn without repetition from the ids sorted in code-unit order; all of them when there are fewer. */
function draw(ids, size, random) {
  const pool = [...new Set(ids)].sort(byCode)
  for (let i = 0; i < Math.min(size, pool.length); i++) {
    const j = i + Math.floor(random() * (pool.length - i))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return pool.slice(0, size)
}

const dir = process.argv[2]
if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) {
  process.stderr.write(`Usage: node scripts/sample-check.mjs <project folder>${dir ? `\nDirectory not found: ${dir}` : ""}\n`)
  process.exit(1)
}

const graph = indexProject(resolve(dir))
const index = buildIndex(graph)

const reached = (node) =>
  (index.inEdges.get(node.id) ?? []).some((edge) => edge.from !== node.id) || index.entryPointsByNode.has(node.id)
const place = (node) => `${node.id}  (${node.file}:${node.startLine})`

// a nested function is named after its outer one ("PadPage.deletePad"): its own name, the last part, is what starts
// with a capital letter in a component
const ownName = (name) => name.slice(name.lastIndexOf(".") + 1)
const components = graph.nodes
  .filter((n) => n.kind === "function" && /\.(tsx|jsx)$/.test(n.file) && /^\p{Lu}/u.test(ownName(n.name)))
  .map((n) => n.id)
const handlers = graph.entryPoints.filter((e) => e.kind === "route").flatMap((e) => e.nodes)

const random = generator(SEED)
const yesNo = (ok) => (ok ? "yes" : "NO ")

const sampled = draw(components, SAMPLE_SIZE, random)
let failed = 0
process.stdout.write(`Components: ${sampled.length} of ${new Set(components).size}\n`)
if (sampled.length === 0) process.stdout.write("  SKIP (none in this project)\n")
for (const id of sampled) {
  const node = index.nodeById.get(id)
  const isReached = reached(node)
  if (!isReached) failed++
  process.stdout.write(`  caller or entry point ${yesNo(isReached)}  ${place(node)}\n`)
}

const listed = draw(handlers, SAMPLE_SIZE, random)
process.stdout.write(`Route handlers: ${listed.length} of ${new Set(handlers).size}, taken from the routes the tool found (to read; nothing is checked)\n`)
if (listed.length === 0) process.stdout.write("  (none in this project)\n")
for (const id of listed) process.stdout.write(`  ${place(index.nodeById.get(id))}\n`)

const edges = graph.stats.edges.sure + graph.stats.edges.unsure
const unlinked = graph.stats.unlinkedReferences
// places in the code against links: a ratio to compare two runs on one project, not a share of the links that are missing
const perHundred = edges === 0 ? "n/a (no links)" : ((unlinked / edges) * 100).toFixed(2)
process.stdout.write(`Links: ${edges}\nunlinkedReferences: ${unlinked}\nunlinkedReferences per 100 links: ${perHundred}\n`)

const result = sampled.length === 0 ? "SKIP, no component to sample"
  : failed === 0 ? "PASS" : `FAIL, ${failed} sampled component${failed === 1 ? " has" : "s have"} neither a caller nor an entry point`
process.stdout.write(`Result: ${result}\n`)
process.exitCode = failed > 0 ? 1 : 0
