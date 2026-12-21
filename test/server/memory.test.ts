import v8 from "node:v8"
import vm from "node:vm"
import { expect, test } from "vitest"
import { repo } from "../core/helpers/repo.js"
import { start } from "./helpers.js"

v8.setFlagsFromString("--expose-gc")
const collect = vm.runInNewContext("gc") as () => void
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

test("fifty refreshes with a comparison do not grow the heap", { timeout: 300_000 }, async () => {
  const files: Record<string, string> = { "package.json": '{ "type": "module" }' }
  for (let i = 0; i < 40; i++) files[`src/m${i}.js`] = `import { f${(i + 1) % 40} } from "./m${(i + 1) % 40}.js"\nexport function f${i}(n) { return n > 0 ? f${(i + 1) % 40}(n - 1) : ${i} }\n`
  const r = repo(files)
  const first = r.git("rev-parse", "HEAD")
  const s = await start(r.root)
  const heap: number[] = []
  for (let round = 0; round < 55; round++) {
    r.write({ "src/m0.js": files["src/m0.js"].replace(": 0 }", `: ${round + 1} }`) })
    expect((await s.post("/api/reindex")).status).toBe(200)
    expect((await s.get(`/api/changes?base=git:${first}`)).status).toBe(200)
    collect()
    if (round >= 5) heap.push(process.memoryUsage().heapUsed)
  }
  const [early, late] = [median(heap.slice(0, 10)), median(heap.slice(-10))]
  console.log(`heap after gc: first ten ${(early / 1e6).toFixed(1)} MB, last ten ${(late / 1e6).toFixed(1)} MB, ratio ${(late / early).toFixed(3)}`)
  expect(late / early).toBeLessThanOrEqual(1.1)
})
