import type { Effect, EffectKind, EffectRule, ExternalCall, GraphNode } from "../model.js"
import { byCode } from "./index.js"

const packages = new Map<string, EffectKind>()
function register(kind: EffectKind, names: string) {
  for (const name of names.split(" ")) packages.set(name, kind)
}
register("database", "pg mysql mysql2 mongodb mongoose @prisma/client knex sequelize typeorm drizzle-orm better-sqlite3 sqlite3 redis ioredis sqlite")
register("network", "axios got node-fetch undici ky ws nodemailer")
register("files", "fs fs/promises fs-extra")
register("process", "execa")

const response = new Set(["send", "json", "jsonp", "render", "redirect", "end", "sendFile", "sendStatus", "download"])
const globals = new Set(["fetch", "XMLHttpRequest", "WebSocket", "navigator.sendBeacon"])
const writes = new Set([
  "write", "writev", "writeFile", "appendFile", "createWriteStream", "truncate", "ftruncate", "copyFile", "cp",
  "rm", "rmdir", "unlink", "rename", "mkdir", "mkdtemp", "link", "symlink", "chmod", "fchmod", "lchmod", "chown",
  "fchown", "lchown", "utimes", "lutimes", "futimes", "move", "outputFile", "outputJson", "writeJson", "ensureDir",
  "ensureFile", "remove", "emptyDir", "mkdtempDisposable", "ensureLink", "ensureSymlink", "copy", "writeJSON",
  "outputJSON", "mkdirs", "mkdirp", "createFile", "createLink", "createSymlink",
])
const reads = new Set([
  "read", "readv", "readFile", "createReadStream", "opendir", "readdir", "readlink", "realpath", "exists", "access",
  "stat", "statfs", "fstat", "lstat", "glob", "readJson", "readJSON", "pathExists", "readLines",
])
// These touch files but the method alone does not establish whether a file was read or written.
const otherFileMethods = new Set(["open", "close", "watch", "watchFile", "unwatchFile", "fsync", "fdatasync", "sync", "datasync"])

const normalize = (name: string) => name.replace(/^node:/, "")
export const packageName = (name: string) => name.split("/", name.startsWith("@") ? 2 : 1).join("/")

/** A method on a returned value, e.g. readdirSync().filter(), need not belong to fs. */
export function fileOperation(module: string, method: string): boolean | undefined {
  if (packages.get(packageName(normalize(module))) !== "files") return undefined
  method = method.replace(/Sync$/, "")
  return writes.has(method) || reads.has(method) || otherFileMethods.has(method)
}

function kindOf(call: ExternalCall, rules: readonly EffectRule[]): EffectKind | undefined {
  const { name } = call
  const method = name.slice(name.lastIndexOf(".") + 1)
  const module = normalize(call.module)
  if (method === "bind" || method === "then" || method === "catch" || method === "finally") return
  if (module === "<global>") {
    if (globals.has(name)) return "network"
    if (name === "process.exit" || name === "process.kill") return "process"
    if (name.startsWith("console.") || /^process\.(stdout|stderr)\.write$/.test(name)) return "output"
    if (/^(localStorage|sessionStorage)\.(setItem|removeItem|clear)$/.test(name)) return "storage"
    return
  }
  const pkg = packageName(module)
  for (const rule of rules) {
    if (rule.packages.some(p => normalize(p) === module || normalize(p) === pkg)) return rule.kind
  }
  if (fileOperation(module, method) === false) return
  if (pkg === "http" || pkg === "https") return method === "get" || method === "request" ? "network" : undefined
  if (pkg === "child_process") return /^(exec(File)?|spawn|fork)(Sync)?$/.test(method) ? "process" : undefined
  if (pkg === "process") {
    if (name === "exit" || name === "kill") return "process"
    if (name === "stdout.write" || name === "stderr.write") return "output"
  }
  if (pkg === "console") return "output"
  // express.json() installs a body parser. Only a method of a response has a receiver name here.
  if (pkg === "express") return name.includes(".") && response.has(method) ? "response" : undefined
  return packages.get(module) ?? packages.get(pkg)
}

/** Classification happens at query time, leaving graph data and the blast radius unchanged. */
export function effectsOf(node: GraphNode, rules: readonly EffectRule[] = []): Effect[] {
  const out: Effect[] = []
  for (const call of node.externalCalls) {
    const kind = kindOf(call, rules)
    if (!kind) continue
    const method = call.name.slice(call.name.lastIndexOf(".") + 1).replace(/Sync$/, "")
    const access = kind !== "files" ? undefined : writes.has(method) ? "write" : reads.has(method) ? "read" : undefined
    out.push({ ...call, lines: [...call.lines], kind, primary: kind === "files" ? access === "write" : kind !== "output",
      ...(access && { access }) })
  }
  return out.sort((a, b) => a.lines[0] - b.lines[0] || byCode(a.module, b.module) || byCode(a.name, b.name))
}
