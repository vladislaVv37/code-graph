// Proves that the packed tool installs into a clean folder outside the repository and runs from there:
//   node scripts/check-package.mjs
// 1 pack      `npm pack --json --pack-destination <a new folder under the system temp folder>`; the prepack script
//             builds the tool first.
// 2 contents  the archive holds nothing but dist/, README.md, LICENSE and package.json, and holds README.md, LICENSE,
//             dist/cli/main.js and dist/web/index.html.
// 3 install   a second new folder under the system temp folder gets a minimal package.json and the archive
//             (`npm install --no-audit --no-fund --prefer-offline --ignore-scripts <archive>`: no install script runs).
// 4 index     the installed `codegraph` command (node_modules/.bin) indexes test/fixtures/shop: exit code 0, 10 files.
// 5 trail     the route shows its response and a sure path to priceOf.
// 6 diff      outside git the installed command first finds no base, then compares with its own snapshot.
//             The project copy and CODEGRAPH_HOME each get a new folder.
// 7 serve     the installed command serves the shop on a free port from 4610 up. Check its page, script,
//             stylesheet and /api/graph with 10 files. The server must stop within 10 s.
// 8 mcp       two generations of SDK clients list and call the installed tools. Check the activity switches and EOF.
// 9 clean up  the four folders are removed, each only after checking that it is the folder this script made.
// Prints one line per step and a last line `package check: ok` or `package check: FAILED (<step>)`; exit code 0 or 1.
// The server is stopped and the folders are removed also when a step fails. Nothing is written into the fixture; in the
// repository only the prepack build writes, into dist/.
import { spawn, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const REPO = fileURLToPath(new URL("..", import.meta.url))
const SHOP = join(REPO, "test", "fixtures", "shop")
const SHOP_FILES = 10
const REQUIRED = ["README.md", "LICENSE", "dist/cli/main.js", "dist/web/index.html"]
const FIRST_PORT = 4610, LAST_PORT = 4699
const PREFIX = "codegraph-package-"
const isWindows = process.platform === "win32"

// ---------- running commands ----------

/**
 * One part of a cmd.exe command line, in double quotes where it has more than letters, digits and `-_.:\/=`. A plain
 * name stays bare: a batch file started as `"npm"` reads a wrong folder of its own (`%~dp0`) and fails.
 */
function quote(part) {
  if (/["\r\n%]/.test(part)) throw new Error(`cannot pass this to cmd.exe: ${part}`)
  return /^[\w\-.:\\/=]+$/.test(part) ? part : `"${part}"`
}

/**
 * Runs a command to its end and returns its exit code and output. On Windows `npm` and the shims in node_modules/.bin
 * are .cmd files, which Node starts only through cmd.exe: there the command line is one string with every part quoted.
 */
function run(command, args, { cwd, timeout, env }) {
  const options = { cwd, env, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  const result = isWindows
    ? spawnSync([command, ...args].map(quote).join(" "), { ...options, shell: true })
    : spawnSync(command, args, options)
  if (result.error) throw new Error(`${basename(command)} did not finish: ${result.error.message}`)
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

/** The last non-empty lines of an output, on one line. */
const tail = (text, count = 3) => text.split(/\r?\n/).filter((l) => l.trim() !== "").slice(-count).join(" | ")

// ---------- the folders ----------

const made = []

/** A new, empty folder under the system temp folder, outside the repository. */
function makeFolder() {
  const dir = mkdtempSync(join(tmpdir(), PREFIX))
  made.push(dir)
  const rel = relative(REPO, dir)
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) throw new Error(`the temp folder is inside the repository: ${dir}`)
  return dir
}

/** Removes the folders this script made; refuses a path that is not one of them directly under the system temp folder. */
function removeFolders() {
  const problems = []
  for (const dir of made.splice(0).reverse()) {
    if (resolve(dirname(dir)) !== resolve(tmpdir()) || !basename(dir).startsWith(PREFIX)) {
      problems.push(`not removed, not a folder of this script: ${dir}`)
      continue
    }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (error) {
      problems.push(`${dir}: ${error.message}`)
    }
    if (existsSync(dir)) problems.push(`still there: ${dir}`)
  }
  return problems
}

// ---------- the server ----------

let server

/** The first port from FIRST_PORT up that nothing listens on at 127.0.0.1. */
async function freePort() {
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    const free = await new Promise((done) => {
      const probe = createServer()
      probe.once("error", () => done(false))
      probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)))
    })
    if (free) return port
  }
  throw new Error(`no free port from ${FIRST_PORT} to ${LAST_PORT}`)
}

/**
 * Resolves with the address the server prints; rejects when it cannot be started (spawn fails: ENOENT, EACCES,
 * EAGAIN), when it exits first or when it prints nothing within the time.
 */
function addressOf(child, timeout) {
  let out = "", err = ""
  return new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no address printed within ${timeout / 1000} s`)), timeout)
    child.once("error", (error) => {
      clearTimeout(timer)
      fail(new Error(`the server could not be started: ${error.message}`))
    })
    child.stdout.on("data", (chunk) => {
      out += chunk
      const found = /running at (http:\/\/\S+)/.exec(out)
      if (found) {
        clearTimeout(timer)
        done(found[1].replace(/\/$/, ""))
      }
    })
    child.stderr.on("data", (chunk) => { err += chunk })
    child.once("exit", (code) => {
      clearTimeout(timer)
      fail(new Error(`the server exited with code ${code}: ${tail(err || out)}`))
    })
  })
}

const STOP_TIMEOUT = 10_000

/**
 * Stops the server and says whether it ended: true when it exited within STOP_TIMEOUT (or never ran, or had already
 * ended), false when it still runs. A server that still runs is let go (its pipes closed, the child unreferenced), so
 * that this script can still clean up and end.
 */
async function stopServer() {
  const child = server
  server = undefined
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return true
  const exited = new Promise((done) => child.once("exit", () => done(true)))
  child.kill()
  let timer
  const ended = await Promise.race([exited, new Promise((done) => { timer = setTimeout(() => done(false), STOP_TIMEOUT) })])
  clearTimeout(timer)
  if (!ended) {
    child.stdout?.destroy()
    child.stderr?.destroy()
    child.unref()
  }
  return ended
}

/** The message of a server that did not end when it was stopped. */
const stillRunning = (pid) => `the server did not end within ${STOP_TIMEOUT / 1000} s of being stopped (process ${pid})`

/** GET with a time limit; any status but 200 fails. */
async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (response.status !== 200) throw new Error(`GET ${url}: ${response.status}`)
  return response
}

// ---------- the steps ----------

const state = {}

/** The JSON of `npm pack --json`; the output of the prepack build may stand before it. */
function packResult(stdout) {
  const start = stdout.search(/^\[\s*\{/m)
  if (start < 0) throw new Error(`no JSON in the output of npm pack: ${tail(stdout)}`)
  const [result] = JSON.parse(stdout.slice(start, stdout.lastIndexOf("]") + 1))
  return result
}

async function pack() {
  const dir = makeFolder()
  const result = run("npm", ["pack", "--json", "--pack-destination", dir], { cwd: REPO, timeout: 600_000 })
  if (result.code !== 0) throw new Error(`npm pack exited with code ${result.code}: ${tail(result.stderr || result.stdout)}`)
  const packed = packResult(result.stdout)
  state.archive = join(dir, packed.filename)
  state.files = packed.files.map((f) => f.path.replace(/\\/g, "/"))
  if (!existsSync(state.archive)) throw new Error(`no archive at ${state.archive}`)
  return packed.filename
}

async function contents() {
  const allowed = (path) => path === "README.md" || path === "LICENSE" || path === "package.json" || path.startsWith("dist/")
  const extra = state.files.filter((path) => !allowed(path))
  const missing = REQUIRED.filter((path) => !state.files.includes(path))
  const parts = [`${state.files.length} files`]
  if (extra.length > 0) parts.push(`should not be there: ${extra.join(", ")}`)
  if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`)
  if (extra.length > 0 || missing.length > 0) throw new Error(parts.join("; "))
  return parts[0]
}

async function install() {
  const dir = makeFolder()
  state.app = dir
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "codegraph-package-check", version: "0.0.0", private: true }, null, 2) + "\n")
  const result = run("npm", ["install", "--no-audit", "--no-fund", "--prefer-offline", "--ignore-scripts", "--loglevel", "http", state.archive],
    { cwd: dir, timeout: 600_000 })
  if (result.code !== 0) throw new Error(`npm install exited with code ${result.code}: ${tail(result.stderr || result.stdout)}`)
  if (!existsSync(join(dir, "node_modules", "codegraph", "package.json"))) throw new Error("node_modules/codegraph is not there")
  // `npm http fetch GET 200 <url> 12ms (cache stale)`: a request answered from npm's cache without asking the registry
  // ends in `(cache hit)` or, under --prefer-offline, `(cache stale)`; `(cache revalidated)`, `(cache updated)` or no
  // mark at all means the registry was asked
  const fetches = result.stderr.split(/\r?\n/).filter((line) => /\bhttp fetch \w+ \d+ /.test(line))
  const network = fetches.filter((line) => !/\(cache (hit|stale)\)\s*$/.test(line))
  const added = /added \d+ packages?/.exec(result.stdout)?.[0] ?? "installed"
  return `${added}, ${fetches.length} registry fetches, ${network.length} of them over the network`
}

/** The installed `codegraph` command. */
const shim = () => join(state.app, "node_modules", ".bin", isWindows ? "codegraph.cmd" : "codegraph")

async function index() {
  if (!existsSync(shim())) throw new Error(`no command at ${shim()}`)
  const result = run(shim(), ["index", SHOP], { cwd: state.app, timeout: 120_000 })
  if (result.code !== 0) throw new Error(`exit code ${result.code}: ${tail(result.stderr || result.stdout)}`)
  const files = /^Files\s+(\d+)\s*$/m.exec(result.stdout)
  if (!files || Number(files[1]) !== SHOP_FILES) throw new Error(`expected ${SHOP_FILES} files, the output was: ${tail(result.stdout, 11)}`)
  return `${SHOP_FILES} files`
}

async function trail() {
  const query = (...args) => {
    const result = run(shim(), ["trail", "GET /items", SHOP, "--json", ...args], { cwd: state.app, timeout: 120_000 })
    if (result.code !== 0) throw new Error(`exit code ${result.code}: ${tail(result.stderr || result.stdout)}`)
    return JSON.parse(result.stdout)
  }
  const report = query()
  const effect = report.trail.results[0]?.effect
  if (report.entryPoint?.label !== "GET /items" || effect?.kind !== "response" || effect.lines[0] !== 4) {
    throw new Error("the route did not lead to its response on line 4")
  }
  const { path, nodes } = query("--to", "priceOf")
  if (!path.found || path.certainty !== "sure" || nodes.map(n => n.name).join("/") !== "listItems/priceOf") {
    throw new Error("expected a sure path from listItems to priceOf")
  }
  return "GET /items, response and path to priceOf"
}

async function diff() {
  const project = makeFolder()
  state.project = project
  state.env = { ...process.env, CODEGRAPH_HOME: makeFolder() }
  cpSync(SHOP, project, { recursive: true })
  function firstLine(command, ...args) {
    const result = run(shim(), [command, project, ...args], { cwd: state.app, env: state.env, timeout: 120_000 })
    if (result.code !== 0) throw new Error(`${command} exited with code ${result.code}: ${tail(result.stderr || result.stdout)}`)
    return result.stdout.split(/\r?\n/, 1)[0]
  }
  const empty = firstLine("diff")
  if (empty !== "Nothing to compare with: this folder is not in a git repository and has no snapshot.") {
    throw new Error(`unexpected first line without a snapshot: ${empty}`)
  }
  firstLine("snapshot", "--name", "first")
  const saved = firstLine("diff")
  if (!saved.startsWith("Since the snapshot first")) throw new Error(`unexpected first line with a snapshot: ${saved}`)
  return "no base, then the snapshot first"
}

/**
 * The command the server is started with. On Windows the shim is a .cmd file, so cmd.exe would stand between this
 * script and the server, and stopping cmd.exe leaves the server running; there the file the shim runs, the `bin` of the
 * installed package, is started with this Node (step 4 has run the shim itself).
 */
function serveCommand() {
  if (!isWindows) return [shim(), []]
  const root = join(state.app, "node_modules", "codegraph")
  const { bin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  return [process.execPath, [join(root, typeof bin === "string" ? bin : bin.codegraph)]]
}

async function serve() {
  const port = await freePort()
  const [command, args] = serveCommand()
  server = spawn(command, [...args, "serve", SHOP, "--no-open", "--port", String(port)],
    { cwd: state.app, env: state.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
  const url = await addressOf(server, 60_000)

  const page = await get(`${url}/`)
  const type = page.headers.get("content-type") ?? ""
  const html = await page.text()
  if (!type.startsWith("text/html") || !html.includes('id="root"')) throw new Error(`GET ${url}/ is not the page (${type})`)
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1])
  const styles = [...html.matchAll(/<link\b[^>]*>/g)].map((m) => m[0])
    .filter((tag) => /\brel="stylesheet"/.test(tag)).map((tag) => /\bhref="([^"]+)"/.exec(tag)?.[1]).filter(Boolean)
  if (scripts.length === 0 || styles.length === 0) throw new Error(`the page names ${scripts.length} scripts and ${styles.length} stylesheets`)
  for (const asset of [...scripts, ...styles]) await get(new URL(asset, `${url}/`).href)

  const graph = await (await get(`${url}/api/graph`)).json()
  if (graph.files?.length !== SHOP_FILES) throw new Error(`/api/graph has ${graph.files?.length} files, expected ${SHOP_FILES}`)
  const pid = server.pid
  if (!(await stopServer())) throw new Error(stillRunning(pid))
  return `${url}: the page, ${scripts.length + styles.length} assets, /api/graph with ${SHOP_FILES} files; stopped`
}

async function mcp() {
  const { Client } = await import("@modelcontextprotocol/client")
  const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio")
  const { Client: Legacy } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { StdioClientTransport: LegacyTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js")
  const [command, args] = serveCommand()
  const dir = join(state.env.CODEGRAPH_HOME, "activity")
  const env = { ...state.env, CLAUDE_PROJECT_DIR: state.project, CODEGRAPH_ACTIVITY: "0" }
  const info = { name: "package-check", version: "1" }
  const bin = join(state.app, "node_modules", "codegraph", "dist", "cli", "main.js")

  // Make accidental eager loading of the MCP SDK fail on the production installation.
  const hook = join(state.app, "reject-sdk.mjs")
  writeFileSync(hook, `import { register } from 'node:module'
    register('data:text/javascript,' + encodeURIComponent(\`export function resolve(name, ctx, next) {
      if (name.includes('@modelcontextprotocol/')) throw new Error('MCP loaded by a regular command')
      return next(name, ctx)
    }\`))`)
  for (const query of [["index"], ["blast", "priceOf"]]) {
    const result = run(process.execPath, ["--import", "./reject-sdk.mjs", bin, ...query, state.project], { cwd: state.app, timeout: 120_000, env })
    if (result.code !== 0) throw new Error(tail(result.stderr))
  }
  for (const modern of [true, false]) {
    const client = modern ? new Client(info, { versionNegotiation: { mode: { pin: "2026-07-28" } } }) : new Legacy(info)
    const Pipe = modern ? StdioClientTransport : LegacyTransport
    const pipe = new Pipe({ command, args: [...args, "mcp", ...(modern ? ["--activity"] : [])], cwd: state.app,
      env: { ...env, CODEGRAPH_ACTIVITY: modern ? "0" : "1" }, stderr: "pipe" })
    try {
      await client.connect(pipe)
      if ((await client.listTools()).tools.length !== 6) throw new Error("expected six tools")
      let version
      async function ask(name, args) {
        const result = await client.callTool({ name, arguments: args })
        const text = result.content[0].text
        const source = !result.isError && args.format === "source"
        const reply = JSON.parse(source ? text.split("\n", 1)[0] : text)
        if (result.isError) throw new Error(reply.error)
        if (!reply.v || (version ? reply.v !== version || reply.rebuilt : !reply.rebuilt)) throw new Error("expected one shared index")
        version = reply.v
        return source ? text.split("\n") : reply
      }
      const id = (await ask("find", { query: "priceOf" })).results[0]?.id
      if (id !== "src/price.js#priceOf") throw new Error("wrong search result")
      const path = await ask("trail", { from: "GET /items", to: id })
      if (path.certainty !== "sure" || path.steps.at(-1)?.id !== id) throw new Error("wrong path to priceOf")
      const fn = await ask("function", { id, fields: ["code"] })
      if (!fn.code.includes("round(base(item)") || fn.calls || fn.callers) throw new Error("expected code alone")
      const hit = (await ask("find", { mode: "text", query: "base(item) * 1.2" })).results[0]
      if (hit?.file !== "src/price.js" || hit.line !== 4) throw new Error("wrong literal search result")
      const range = await ask("function", { file: hit.file, from_line: hit.line, to_line: hit.line })
      if (range.code !== hit.text) throw new Error("source and literal search disagree")
      const batch = await ask("find", { mode: "text", queries: ["base(item) * 1.2", "return item.price"], path: hit.file })
      const row = batch.groups[1].results[0]
      if (batch.files[row.file - 1] !== hit.file || batch.groups[0].results[0].text !== hit.text) throw new Error("wrong grouped search")
      const spans = await ask("function", { format: "source", reads: [
        { id, from_line: hit.line, to_line: hit.line }, { file: hit.file, from_line: row.line, to_line: row.line },
      ] })
      if (spans.length !== 5 || spans[2] !== hit.line + " " + hit.text || spans[4] !== row.line + " " + row.text) {
        throw new Error("wrong source ranges")
      }
      if ((await ask("blast_radius", { target: id })).summary.entryPoints !== 3) throw new Error("wrong blast radius")
      if ((await ask("changes", { base: "session" })).nodes.length) throw new Error("unexpected changes")
    } finally { await client.close() }
    const files = readdirSync(dir)
    if (files.length !== 1) throw new Error("expected a single log")
    const records = readFileSync(join(dir, files[0]), "utf8").trim().split("\n").map(s => JSON.parse(s))
    if (records.length !== (modern ? 9 : 18) || records.at(-1).tool !== "changes") throw new Error("missing activity")
  }
  const clear = run(shim(), ["mcp", "--clear-activity"], { cwd: state.app, env, timeout: 30_000 })
  if (clear.code || readdirSync(dir).length) throw new Error("could not clear activity")
  const eof = run(process.execPath, [bin, "mcp", state.project], { cwd: state.app, env, timeout: 10_000 })
  if (eof.code !== 0 || eof.stdout || eof.stderr) throw new Error("unexpected output or exit on EOF")
  return "both SDKs, settings, EOF and lazy loading"
}

// ---------- the run ----------

const steps = [["pack", pack], ["contents", contents], ["install", install], ["index", index], ["trail", trail], ["diff", diff],
  ["serve", serve], ["mcp", mcp]]
let failed
for (const [at, [name, step]] of steps.entries()) {
  const label = `${at + 1} ${name}:`
  if (failed) {
    console.log(`${label} skipped`)
    continue
  }
  try {
    console.log(`${label} ok, ${await step()}`)
  } catch (error) {
    failed = name
    console.log(`${label} FAILED, ${error instanceof Error ? error.message : String(error)}`)
  }
}

// a step that failed while the server ran left it running: stop it here
const pid = server?.pid
if (!(await stopServer())) {
  failed ??= "serve"
  console.log(`  ${stillRunning(pid)}`)
}
const count = made.length
const problems = removeFolders()
if (problems.length > 0) {
  failed ??= "clean up"
  console.log(`${steps.length + 1} clean up: FAILED, ${problems.join("; ")}`)
} else {
  console.log(`${steps.length + 1} clean up: ok, ${count} folders removed`)
}
console.log(failed ? `package check: FAILED (${failed})` : "package check: ok")
process.exitCode = failed ? 1 : 0
