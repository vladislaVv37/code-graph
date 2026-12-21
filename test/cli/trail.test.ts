import { expect, test } from "vitest"
import { runCli } from "../../src/cli/main.js"
import type { TrailReport } from "../../src/core/model.js"
import { tree } from "../core/helpers/tree.js"

async function run(cwd: string, ...args: string[]) {
  const out: string[] = [], err: string[] = []
  const code = await runCli(args, { cwd, stdout: t => out.push(t), stderr: t => err.push(t) })
  return { code, out: out.join("\n"), err: err.join("\n") }
}

const shop = "test/fixtures/shop"

test("route queries keep their label and the default output folds calls without effects", async () => {
  const plain = await run(shop, "trail", "GET /items")
  expect(plain.code).toBe(0)
  expect(plain.out).toContain("Trail from GET /items  server.js:4")
  expect(plain.out).toContain("response  res.json (express)  src/items.js:4")
  expect(plain.out).toContain("--all")
  expect(plain.out).not.toContain("priceOf")
  expect((await run(shop, "trail", "route:GET /items", "--all")).out).toContain("priceOf")
  const limited = await run(shop, "trail", "/items", "--depth", "0")
  expect(limited.code).toBe(2)
  const cut = JSON.parse((await run(shop, "trail", "GET /items", "--depth", "0", "--json")).out)
  expect(cut.trail.truncated).toBe(true)
  expect(cut.trail.steps).toHaveLength(1)
})

test("a JSON report includes each step node once, keeps repeats, and carries the note and incomplete-graph warning", async () => {
  const dir = tree({
    "app.js": "function log(){console.log('done')}\nfunction run(){\nnext()\nlog()\n}\nfunction next(){log()}\napp.get('/x',run)",
    "ignored.astro": "",
  })
  const json = await run(dir, "trail", "GET /x", "--json")
  expect(json).toMatchObject({ code: 0, err: "" })
  const report: TrailReport = JSON.parse(json.out)
  expect(report.trail.start).toEqual({ nodes: ["app.js#run"], entryPoint: "route:GET /x" })
  expect(report.entryPoint?.label).toBe("GET /x")
  expect(report.nodes.map(n => n.name)).toEqual(["run", "next", "log"])
  expect(report.trail.steps.at(-1)?.repeat).toBe(3)
  expect(report.trail.results).toMatchObject([{ step: 3, alsoFrom: [4] }])
  expect(report.note).toContain("Static order")
  expect(report.warnings?.join(" ")).toContain("ignored.astro")
  const text = await run(dir, "trail", "run", "--ignore", "*.astro")
  expect(text.out).toContain("1 → 2 → 3")
  expect(text.out).not.toContain("ignored.astro")
})

test("path success, guess, filters, and no path all use the correct exit code", async () => {
  const r = await run(shop, "trail", "GET /items", "--to", "priceOf", "--json")
  expect(r.code).toBe(0)
  expect(JSON.parse(r.out)).toMatchObject({
    path: { found: true, certainty: "sure" }, nodes: [{ name: "listItems" }, { name: "priceOf" }],
    note: expect.stringMatching(/Conditions/),
  })
  const dir = tree({ "a.js": "class Mail { send(){} }\nfunction go(x){x.send()}" })
  const unsure = await run(dir, "trail", "go", "--to", "send")
  expect(unsure.code).toBe(0)
  expect(unsure.out).toMatch(/unsure links[\s\S]*name-match/)
  const missing = await run(dir, "trail", "go", "--to", "send", "--no-unsure", "--json")
  expect(missing.code).toBe(2)
  expect(JSON.parse(missing.out)).toMatchObject({ path: { found: false, truncated: false }, nodes: [] })
  expect(await run(dir, "trail", "send", "--to", "go")).toMatchObject({ code: 2, out: expect.stringMatching(/No path/) })
})

test("both queries share the blast resolver and invalid options fail before indexing", async () => {
  for (const args of [["total"], ["priceOf", "--to", "total"]]) {
    const r = await run(shop, "trail", ...args, "--json")
    expect(r).toMatchObject({ code: 2, out: "", err: expect.stringContaining("src/cart.js#total") })
  }
  expect((await run(shop, "trail", "priceOf", "--to", "notFound")).code).toBe(2)
  for (const args of [["trail"], ["trail", "go", "--depth", "1.5"], ["trail", "go", "--depth=-1"],
    ["trail", "go", "--depth", "1", "--to", "go"], ["blast", "go", "--to", "go"]]) {
    expect((await run(shop, ...args)).code).toBe(1)
  }
  expect((await run(shop, "--help")).out).toContain("codegraph trail")
})
