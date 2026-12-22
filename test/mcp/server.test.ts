import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { setImmediate } from "node:timers/promises"
import { expect, onTestFinished, test, vi } from "vitest"
import { runMcp } from "../../src/mcp/server.js"
import { tree } from "../core/helpers/tree.js"

const version = "io.modelcontextprotocol/protocolVersion"
const capabilities = "io.modelcontextprotocol/clientCapabilities"
const meta = { [version]: "2026-07-28", [capabilities]: {} }
const fixture = () => tree({ "main.ts": "export function show() { return 3 }\nshow()" })
const tool = (name: string, args: unknown = {}) => ({ name, arguments: args })

function connection(root: string, legacy = false) {
  const input = new PassThrough(), output = new PassThrough()
  const logs: string[] = [], replies: Record<string, any>[] = []
  const done = runMcp({ root, input, output, version: "0.1.0", log: s => logs.push(s) })
  onTestFinished(async () => { input.end(); await done })
  output.setEncoding("utf8")
  output.on("data", s => {
    expect(s.endsWith("\n")).toBe(true)
    for (const line of s.slice(0, -1).split("\n")) {
      const message = JSON.parse(line)
      expect(message.jsonrpc).toBe("2.0")
      replies.push(message)
    }
  })
  function send(id: number | undefined, method: string, params = {}) {
    input.write(JSON.stringify({ jsonrpc: "2.0", method, id, params: { ...(!legacy && { _meta: meta }), ...params } }) + "\n")
  }
  async function reply(id: number | undefined) {
    await vi.waitFor(() => expect(replies.find(r => r.id === id)).toBeDefined(), { timeout: 10_000, interval: 5 })
    return replies.find(r => r.id === id)!
  }
  async function ask(id: number, method: string, params?: object) {
    send(id, method, params)
    return reply(id)
  }
  return { input, done, logs, replies, send, ask, reply }
}

function text(result: Record<string, any>) {
  expect(result.content).toEqual([{ type: "text", text: expect.any(String) }])
  expect(result.structuredContent).toBeUndefined()
  const parsed = JSON.parse(result.content[0].text)
  expect(JSON.stringify(parsed)).toBe(result.content[0].text)
  return parsed
}

test("discover and list do not index, only tools are advertised, unknown arguments give correctable errors", async () => {
  const c = connection(fixture())
  const result = (await c.ask(1, "server/discover")).result
  expect(result).toMatchObject({ resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} } })
  expect(result.capabilities).toEqual({ tools: {} })
  expect(result.instructions.length).toBeLessThanOrEqual(500)
  expect(result.instructions).toMatch(/blast_radius.*src\/file.ts#name.*changes/)
  expect(result.instructions).toContain("trail(from, to)")
  const list = (await c.ask(2, "tools/list")).result
  expect(list.resultType).toBe("complete")
  expect(list.nextCursor).toBeUndefined()
  expect(list.tools.map((t: any) => t.name)).toEqual(["overview", "find", "blast_radius", "function", "trail", "changes"])
  const byName = (name: string) => list.tools.find((t: any) => t.name === name)
  expect(byName("function").inputSchema.properties.fields.items.enum).toContain("code")
  expect(byName("function").inputSchema.properties.file.description).toMatch(/relative/)
  expect(byName("find").inputSchema.properties.mode.enum).toEqual(["symbol", "text"])
  expect(byName("find").inputSchema.properties.queries.maxItems).toBe(10)
  expect(byName("function").inputSchema.properties.reads.maxItems).toBe(4)
  expect(byName("function").inputSchema.properties.format.enum).toEqual(["json", "source"])
  expect(result.instructions).toMatch(/queries.*reads.*source/)
  expect(byName("trail").description).toMatch(/cross-file.*one shortest sure path.*branches/)
  for (const t of list.tools) {
    expect(t.annotations.readOnlyHint).toBe(true)
    expect(t.inputSchema.additionalProperties).toBe(false)
  }
  expect(c.logs).toEqual([])
  const invalid = (await c.ask(3, "tools/call", tool("overview", { typo: true }))).result
  expect(invalid.isError).toBe(true)
  expect(text(invalid).error).toContain("typo")
  const find = (await c.ask(4, "tools/call", tool("find", { query: "show" }))).result
  expect(find.resultType).toBe("complete")
  expect(text(find).results[0].id).toBe("main.ts#show")
  c.input.end()
  await c.done
})

test("malformed input and version errors never pin a legacy connection or break the next request", async () => {
  const c = connection(fixture())
  c.input.write("invalid JSON\r\n")
  expect((await c.reply(undefined)).error.code).toBe(-32700)
  expect((await c.ask(1, "tools/list", { _meta: {} })).error.code).toBe(-32602)
  expect((await c.ask(2, "server/discover")).result.supportedVersions).toContain(meta[version])
  expect((await c.ask(3, "tools/list")).result.tools).toHaveLength(6)
  expect((await c.ask(4, "tools/list", { _meta: { [version]: meta[version] } })).error.code).toBe(-32602)
  const unsupported = await c.ask(5, "tools/list", { _meta: { ...meta, [version]: "2099-01-01" } })
  expect(unsupported.error).toMatchObject({ code: -32022, data: { supported: [meta[version]], requested: "2099-01-01" } })
  expect((await c.ask(6, "tools/list", { _meta: { [capabilities]: {} } })).error.code).toBe(-32602)
  expect((await c.ask(7, "unknown")).error.code).toBe(-32601)
  expect((await c.ask(8, "tools/call", tool("not_a_tool"))).error.code).toBe(-32602)
  c.send(undefined, "notifications/unknown")
  const response = (await c.ask(9, "tools/call", tool("function", { id: "missing" }))).result
  expect(response.isError).toBe(true)
  expect(text(response).error).toMatch(/find/)
  expect(c.replies).toHaveLength(10)
})

test("an unsolicited notification and a non-string version cannot select a protocol generation", async () => {
  const c = connection(fixture())
  c.input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/unknown" }) + "\n")
  expect((await c.ask(1, "tools/list", { _meta: { ...meta, [version]: 123 } })).error?.code).toBe(-32602)
  expect((await c.ask(2, "server/discover")).result?.resultType).toBe("complete")
  expect((await c.ask(3, "tools/list")).result?.resultType).toBe("complete")
  expect(c.replies).toHaveLength(3)
})

test.each(["2025-11-25", "2025-06-18", "2099-01-01"])("legacy initialization with %s, ping, list and call", async protocolVersion => {
  const c = connection(fixture(), true)
  const init = await c.ask(1, "initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } })
  expect(init.result.protocolVersion).toBe(protocolVersion === "2099-01-01" ? "2025-11-25" : protocolVersion)
  c.send(undefined, "notifications/initialized")
  expect((await c.ask(2, "ping")).result).toBeDefined()
  expect((await c.ask(3, "tools/list")).result.tools).toHaveLength(6)
  const find = (await c.ask(4, "tools/call", tool("find", { query: "show" }))).result
  expect(find.resultType).toBeUndefined()
  expect(text(find).results[0].id).toBe("main.ts#show")
  expect(c.replies).toHaveLength(4)
})

test("three back-to-back tool calls keep their own ids and share one build", async () => {
  const c = connection(fixture())
  c.send(40, "tools/call", tool("overview"))
  c.send(20, "tools/call", tool("find", { query: "show" }))
  c.send(60, "tools/call", tool("blast_radius", { target: "show" }))
  expect(text((await c.reply(40)).result).summary.files).toBe(1)
  expect(text((await c.reply(20)).result).results[0].id).toBe("main.ts#show")
  expect(text((await c.reply(60)).result).targets).toEqual(["main.ts#show"])
  expect(c.logs.filter(s => s.startsWith("Indexing"))).toHaveLength(1)
  expect(c.replies).toHaveLength(3)
})

test.each([false, true])("grouped lookups and literal source survive one stdio frame per call, legacy=%s", async legacy => {
  const c = connection(fixture(), legacy)
  if (legacy) {
    await c.ask(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })
    c.send(undefined, "notifications/initialized")
  }
  const hits = text((await c.ask(2, "tools/call", tool("find", { queries: ["show", "unknown"] }))).result)
  const id = hits.groups[0].results[0].id
  expect(hits.groups[1]).toEqual({ total: 0, results: [] })
  const args = { reads: [{ id }, { file: "main.ts", from_line: 2 }], format: "source" }
  const { result } = await c.ask(3, "tools/call", tool("function", args))
  expect(result.content).toEqual([{ type: "text", text: expect.any(String) }])
  const lines = result.content[0].text.split("\n")
  expect(JSON.parse(lines[0])).toEqual({ v: hits.v, count: 2 })
  expect(JSON.parse(lines[1])).toMatchObject({ id, fromLine: 1, toLine: 1 })
  expect(lines[2]).toBe("1 export function show() { return 3 }")
  expect(lines[4]).toBe("2 show()")
  const invalid = await c.ask(4, "tools/call", tool("function", { ...args, fields: ["calls"] }))
  expect(invalid.result.isError).toBe(true)
  expect(text(invalid.result).error).toMatch(/reads/)
  expect(c.logs.filter(s => s.startsWith("Indexing"))).toHaveLength(1)
})

test("sequential source, path and impact investigations share one index until a real edit", async () => {
  const root = tree({
    "lib.ts": "export const RATE = 3\nexport function fee() { return RATE }",
    "main.ts": "import { fee } from './lib'\nfunction run() { return fee() }\nrun()",
  })
  const c = connection(root)
  let seq = 0
  const query = async (name: string, args = {}) => {
    const { result } = await c.ask(++seq, "tools/call", tool(name, args))
    expect(result.isError).toBeUndefined()
    return text(result)
  }
  const builds = () => c.logs.filter(line => line.startsWith("Indexing")).length
  const start = await query("overview")
  const id = "lib.ts#fee"
  const path = { from: "main.ts#run", to: id, include_unsure: false }
  const literal = { mode: "text", query: "RATE = " }
  const hits = await query("find", literal)
  const { file, line } = hits.results[0]
  const read = await query("function", { file, from_line: line, to_line: line, numbered: true })
  expect(read.code).toBe("1: export const RATE = 3")
  const trail = await query("trail", path)
  expect(trail.steps[1]).toMatchObject({ id, via: { line: 2 } })
  const link = await query("function", { id, fields: ["callers"] })
  expect(link.callers[0].id).toBe(path.from)
  const radius = await query("blast_radius", { target: id })
  expect(radius.summary.entryPoints).toBe(1)
  const empty = await query("changes", { base: "session" })
  expect(empty.nodes).toEqual([])
  for (const response of [hits, read, trail, link, radius, empty]) {
    expect(response.v).toBe(start.v)
    expect(response.rebuilt).toBeUndefined()
  }
  expect(builds()).toBe(1)
  writeFileSync(join(root, "lib.ts"), "export const RATE = 12\nexport function fee() { return RATE * 2 }")
  const edited = await query("find", literal)
  expect(edited.rebuilt).toBe(true)
  expect(edited.v).not.toBe(start.v)
  expect(edited.results[0].text).toBe("export const RATE = 12")
  const changes = await query("changes", { base: "session" })
  expect(changes.nodes).toContainEqual(expect.objectContaining({ id, status: "changed" }))
  expect(changes.v).toBe(edited.v)
  expect(builds()).toBe(2)
})

test("a cancelled first request leaves a usable index and a pending rebuild notice", async () => {
  const c = connection(fixture())
  await c.ask(1, "server/discover")
  c.send(2, "tools/call", tool("overview"))
  for (let i = 0; !c.logs.length && i < 100; i++) await setImmediate()
  expect(c.logs.length).toBeGreaterThan(0)
  c.send(undefined, "notifications/cancelled", { requestId: 2 })
  const next = await c.ask(3, "tools/call", tool("overview"))
  expect(text(next.result)).toMatchObject({ rebuilt: true, summary: { files: 1 } })
  expect(c.logs.filter(s => s.startsWith("Indexing"))).toHaveLength(1)
  expect(c.replies.some(r => r.id === 2 && r.result)).toBe(false)
})

test("a missing root is reported to the caller after a successful startup", async () => {
  const root = fixture(), c = connection(join(root, "absent"))
  expect((await c.ask(1, "server/discover")).result).toBeDefined()
  const result = (await c.ask(2, "tools/call", tool("overview"))).result
  expect(result.isError).toBe(true)
  expect(text(result).error).toMatch(/directory not found/i)
  expect(text(result).error.replaceAll("\\", "/")).not.toContain(root.replaceAll("\\", "/"))
})
