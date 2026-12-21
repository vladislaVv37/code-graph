import { createInterface, type Interface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import { setImmediate } from "node:timers/promises"
import {
  CLIENT_CAPABILITIES_META_KEY, isJSONRPCNotification, isJSONRPCRequest, PROTOCOL_VERSION_META_KEY,
  ProtocolError, ProtocolErrorCode, Server, UnsupportedProtocolVersionError,
} from "@modelcontextprotocol/server"
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { definitions, instructions, knownTool } from "./schema.js"
import { ProjectTools, type ToolOptions } from "./tools.js"

const REVISION = "2026-07-28"

/** SDK 2.6 silently skips malformed JSON and checks the revision on opening.
 * Observe syntax errors and check the envelope on subsequent requests too. */
class ProjectTransport extends StdioServerTransport {
  private lines?: Interface

  constructor(private input: Readable, output?: Writable) { super(input, output) }

  override async start() {
    const receive = this.onmessage!, report = this.onerror!
    const reject = (id: string | number | undefined, error: ProtocolError) => {
      const { code, message, data } = error
      void this.send({ jsonrpc: "2.0", id, error: { code, message, data } }).catch(report)
    }
    this.lines = createInterface({ input: this.input, crlfDelay: Infinity, terminal: false })
    this.lines.on("error", report)
    this.lines.on("line", line => {
      try { JSON.parse(line) }
      catch { reject(undefined, new ProtocolError(ProtocolErrorCode.ParseError, "Parse error")) }
    })
    this.onerror = error => {
      if (error.name === "ZodError") reject(undefined, new ProtocolError(ProtocolErrorCode.InvalidRequest, "Invalid request"))
      else report(error)
    }
    let legacy = false, pinned = false
    this.onmessage = message => {
      // Before initialize or a modern request, there is nothing to cancel or acknowledge.
      // Letting a stray notification through can make the SDK select a legacy session.
      if (!legacy && !pinned && isJSONRPCNotification(message)) return
      if (!legacy && isJSONRPCRequest(message)) {
        if (!pinned && message.method === "initialize") legacy = true
        else {
          const meta = message.params?._meta
          const requested = meta?.[PROTOCOL_VERSION_META_KEY]
          const caps = meta?.[CLIENT_CAPABILITIES_META_KEY]
          if (typeof requested === "string" && requested !== REVISION) {
            return reject(message.id, new UnsupportedProtocolVersionError({ supported: [REVISION], requested }))
          }
          if (typeof requested !== "string" || !caps || typeof caps !== "object" || Array.isArray(caps)) {
            return reject(message.id, new ProtocolError(ProtocolErrorCode.InvalidParams,
              "Include protocolVersion and clientCapabilities in the MCP _meta envelope."))
          }
          if (message.method !== "server/discover") pinned = true
        }
      }
      receive(message)
    }
    await super.start()
  }

  override async close() {
    this.lines?.close()
    await super.close()
  }
}

export interface McpOptions extends ToolOptions {
  version: string
  input?: Readable
  output?: Writable
  signal?: AbortSignal
}

export async function runMcp(options: McpOptions) {
  const transport = new ProjectTransport(options.input ?? process.stdin, options.output)
  const tools = new ProjectTools(options)
  let queue = Promise.resolve()
  const handle = serveStdio(() => {
    const server = new Server({ name: "codegraph", version: options.version }, { capabilities: { tools: {} }, instructions })
    server.setRequestHandler("tools/list", () => ({ tools: definitions }))
    server.setRequestHandler("tools/call", (request, ctx) => {
      const { name, arguments: args } = request.params
      if (!knownTool(name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown tool")
      const { signal } = ctx.mcpReq
      const pending = queue.then(async () => {
        // Return from the input callback so the OS can start the next pipe read before we block.
        await setImmediate()
        signal.throwIfAborted()
        const result = tools.prepare(name, args ?? {})
        // Let queued stdio cancellations arrive after a synchronous build, before consuming notices.
        await setImmediate()
        await setImmediate()
        signal.throwIfAborted()
        result.delivered()
        return { content: [{ type: "text" as const, text: result.text }], ...(result.isError && { isError: true }) }
      })
      queue = pending.then(() => {}, () => {})
      return pending
    })
    return server
  }, { transport, onerror: error => options.log?.(error.message) })

  const stop = () => { void handle.close() }
  await new Promise<void>(done => {
    const closed = transport.onclose!
    transport.onclose = () => { closed(); done() }
    if (options.signal?.aborted) stop()
    else options.signal?.addEventListener("abort", stop, { once: true })
  })
  options.signal?.removeEventListener("abort", stop)
  await queue
}
