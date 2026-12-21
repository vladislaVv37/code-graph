import { expect, test } from "vitest"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { effectsOf } from "../../src/core/graph/effects.js"
import { declaringPackage } from "../../src/core/indexer/external.js"
import type { Graph } from "../../src/core/model.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { tree } from "./helpers/tree.js"

const graph = (files: Record<string, string>) => indexProject(tree(files))
const node = (g: Graph, name: string) => g.nodes.find(n => n.name === name)!
const calls = (g: Graph, name: string) => node(g, name).externalCalls.map(c => c.module + " " + c.name)

test("an untyped Express response never calls a same-named project method by accident", () => {
  const g = graph({
    "app.js": [
      "class Mailer { send() {} }",
      "function auth(req, reply, next) { if (!req.user) return reply.send('no'); next() }",
      "app.get('/items', auth, (req, out) => out.status(200).send('ok'))",
      "app.use(function fail(error, request, response, next) { response.send(error.message) })",
      "function unrelated(thing) { thing.send() }",
    ].join("\n"),
  })
  const links = g.edges.filter(e => e.to === "app.js#Mailer.send")
  expect(links.map(e => e.from)).toEqual(["app.js#unrelated"])
  expect(links[0].reason).toBe("name-match")
  expect(calls(g, "auth")).toContain("express reply.send")
  expect(calls(g, "fail")).toContain("express response.send")
  expect(effectsOf(node(g, "<GET /items>")).map(e => e.name)).toEqual(["out.send"])
})

test("methods on a package instance are not name matches, a local instance still resolves", () => {
  const g = graph({
    "db.ts": [
      "import { Pool } from 'pg'",
      "const pool = new Pool()",
      "class Local { query() {} }",
      "export function read(){ return pool.query('select 1') }",
      "export function local(){ return new Local().query() }",
    ].join("\n"),
  })
  const links = g.edges.filter(e => e.to === "db.ts#Local.query")
  expect(links.map(e => e.from)).toEqual(["db.ts#local"])
  expect(links[0].certainty).toBe("sure")
})

test("only definite external receivers lose name matches, including with middleware and shadowing", () => {
  const g = graph({
    "mail.js": "class Mailer{ send(){} render(){} query(){} }\nclass UserRepo{ listAll(){} }",
    "db.js": "const { Pool } = require('pg'); export const pool = new Pool()",
    "app.js": [
      "import { pool } from './db'",
      "import container from 'di'",
      "import express from 'express'",
      "const app = express()",
      "function sendError(res) { res.send() }",
      "function ok(x, y) { y.send('ok') }",
      "app.use(express.json(), ok)",
      "app.get('/users', function users(req, res) {",
      "  pool.query('select')",
      "  const repo = container.resolve('user')",
      "  repo.listAll()",
      "  res.send('ok')",
      "  res.render('view')",
      "  sendError(res)",
      "  function nested(res){ res.send() }",
      "})",
      "plugin.use((a, b) => b.render())",
    ].join("\n"),
  })
  const handler = g.entryPoints.find(e => e.label === "GET /users")!.nodes[0]
  expect(g.edges.filter(e => e.reason === "name-match").map(e => [e.from, e.to])).toEqual([
    [handler, "mail.js#UserRepo.listAll"], [handler + ".nested", "mail.js#Mailer.send"],
    ["app.js#<module>", "mail.js#Mailer.render"], ["app.js#sendError", "mail.js#Mailer.send"],
  ])
  expect(calls(g, "<GET /users>")).toEqual(expect.arrayContaining([
    "express res.send", "express res.render", "pg pool.query", "di repo.listAll",
  ]))
  expect(calls(g, "ok")).toContain("express y.send")
  expect(effectsOf(g.nodes.find(n => n.id === "app.js#<module>")!)).toEqual([])
})

test("typed package methods on parameters and instances are recorded once, with type packages translated", () => {
  const g = graph({
    "tsconfig.json": '{"compilerOptions":{"types":["node"]}}',
    "node_modules/@types/pg/index.d.ts": "export class Pool { query(s: string): Promise<string> }",
    "node_modules/express-serve-static-core/index.d.ts": "export interface Response { json(x: unknown): void }",
    "node_modules/@types/node/index.d.ts": '/// <reference path="./fs.d.ts" />',
    "node_modules/@types/node/fs.d.ts": "declare module 'node:fs' { export interface Handle { writeFile(s: string): void } }",
    "api.ts": [
      "import { Pool } from 'pg'",
      "import type { Response } from 'express-serve-static-core'",
      "import type { Handle } from 'node:fs'",
      "const pool = new Pool()",
      "export function run(db: Pool, res: Response, handle: Handle) {",
      "  pool.query('q'); db.query('q')",
      "  res.json(1); handle.writeFile('x')",
      "}",
    ].join("\n"),
  })
  expect(calls(g, "run")).toEqual(["express res.json", "node:fs handle.writeFile", "pg db.query", "pg pool.query"])
  expect(node(g, "run").externalCalls.every(c => c.count === 1)).toBe(true)
  expect(declaringPackage("a/node_modules/@types/a__b/index.d.ts")).toBe("@a/b")
  expect(declaringPackage("a/node_modules/@types/express-serve-static-core/index.d.ts")).toBe("express")
  expect(declaringPackage("a/node_modules/.prisma/client/default.d.ts")).toBe("@prisma/client")
  expect(declaringPackage("a/node_modules/@types/node/fs/promises.d.ts")).toBe("node:fs/promises")
})

test("without types, constructors, factories, awaits and fluent calls are followed through project imports", () => {
  const g = graph({
    "pool.ts": "import { Pool } from 'pg'; export const pool = new Pool()",
    "app.ts": [
      "import { pool } from './pool'",
      "import mysql from 'mysql2/promise'",
      "import knex from 'knex'",
      "const sql = mysql.createPool({})",
      "export async function run(){",
      " pool.query('select')",
      " const client = await pool.connect()",
      " client.query('select')",
      " sql.execute('select')",
      " return knex('users').where('x').first()",
      "}",
    ].join("\n"),
  })
  expect(calls(g, "run")).toEqual(expect.arrayContaining([
    "pg pool.query", "pg client.query", "mysql2/promise sql.execute", "knex knex.where", "knex knex.first",
  ]))
})

test("platform methods respect bindings and file access is explicit only when known", () => {
  const g = graph({
    "api.js": [
      "import fs from 'node:fs/promises'",
      "import {writeFileSync} from 'fs'",
      "import pg from 'pg/lib/x'",
      "import http from 'http'",
      "import {spawn} from 'node:child_process'",
      "function run(){",
      " fs.readFile('input'); writeFileSync('output', 'ok')",
      " pg.query('q'); fetch('/api'); navigator.sendBeacon('url')",
      " http.get('/test'); http.createServer()",
      " localStorage.setItem('k', 'v'); sessionStorage.getItem('k')",
      " console.log(42); process.stdout.write('ok'); process.kill(5); spawn('cmd')",
      " Math.random(); JSON.stringify({}); [1].map(x => x+1)",
      "}",
      "function local(console, process, localStorage, navigator){",
      " console.log('test'); process.exit(); localStorage.clear(); navigator.sendBeacon()",
      "}",
    ].join("\n"),
  })
  expect(calls(g, "local")).toEqual([])
  const effects = effectsOf(node(g, "run"))
  expect(effects.map(e => e.kind).sort()).toEqual(["database", "files", "files", "network", "network", "network",
    "output", "output", "process", "process", "storage"])
  expect(effects.filter(e => e.kind === "files").map(e => [e.name, e.primary, e.access])).toEqual([
    ["writeFileSync", true, "write"], ["readFile", false, "read"],
  ])
  expect(effects.find(e => e.kind === "database")).not.toHaveProperty("access")
  expect(effects.filter(e => !e.primary).map(e => e.kind)).toEqual(["files", "output", "output"])
  expect(calls(g, "run").filter(c => /Math|JSON|\.map/.test(c))).toEqual([])
})

test("a script setting process.env does not declare a replacement for process in another module", () => {
  const g = graph({
    "config.js": "process.env.BUILD = 'dev'",
    "run.mjs": [
      "export function quit() { process.exit(2) }",
      "export function custom(process) { process.exit(3) }",
    ].join("\n"),
    "other.js": "const process = {exit() {}}; export function local(){ process.exit(4) }",
  })
  expect(calls(g, "quit")).toEqual(["<global> process.exit"])
  expect(calls(g, "custom")).toEqual([])
  expect(calls(g, "local")).toEqual([])
  expect(g.edges.some(e => e.from === "other.js#local" && e.certainty === "sure")).toBe(true)
})

test("configuration adds scoped packages and expands ignore masks without removing functions", () => {
  const root = tree({ "lib/log.ts": "import orm from '@acme/orm/client'; export function log(){ orm.save() }" })
  const before = indexProject(root)
  expect(effectsOf(node(before, "log"))).toEqual([])
  writeFileSync(join(root, "codegraph.config.json"), JSON.stringify({
    effects: [{ kind: "database", packages: ["@acme/orm"] }], trailIgnore: ["lib\\*.ts"],
  }))
  const updated = indexProject(root)
  expect(updated.settings.trailIgnore).toEqual(["lib/log.ts"])
  expect(effectsOf(node(updated, "log"), updated.settings.effects)).toMatchObject([{ kind: "database", primary: true }])
  for (const bad of [{ effects: [{ kind: "typo", packages: ["pkg"] }] }, { effects: "db" },
    { effects: [{ kind: "files", packages: [1] }] }, { trailIgnore: "logging/**" }]) {
    writeFileSync(join(root, "codegraph.config.json"), JSON.stringify(bad))
    expect(() => indexProject(root)).toThrow(Object.keys(bad)[0])
  }
})

test("transforming a file's contents and checking a Stats object do not perform more I/O", () => {
  const g = graph({
    "read.js": [
      "import fs from 'node:fs'",
      "function load(){",
      " const names = fs.readdirSync('/tmp')",
      " names.filter(Boolean).map(x => x)",
      " fs.readFileSync('x').toString().trim()",
      " fs.statSync('y').isDirectory()",
      " fs.promises.readFile('z').catch(console.log)",
      " return console.log.bind(console)",
      "}",
    ].join("\n"),
  })
  expect(effectsOf(node(g, "load")).map(e => [e.name, e.access])).toEqual([
    ["readdirSync", "read"], ["readFileSync", "read"], ["statSync", "read"], ["promises.readFile", "read"],
  ])
})

test("long descriptions and many call sites have bounded previews and exact counts", () => {
  const g = graph({
    "big.js": "// " + "x".repeat(100000) + "\nfunction many(){\n" + "console.log(0)\n".repeat(10000) + "}",
  })
  expect(node(g, "many").doc).toBe("x".repeat(199) + "…")
  expect(node(g, "many").externalCalls).toEqual([{
    module: "<global>", name: "console.log", count: 10000, lines: Array.from({ length: 20 }, (_, i) => i + 3),
  }])
})

test("a workspace package without installed types is not a known external receiver", () => {
  const g = graph({
    "packages/core/package.json": '{"name":"@app/core"}',
    "packages/core/index.ts": "export class Queue { enqueue() {} }",
    "app.ts": "import { Queue } from '@app/core/index'; const q = new Queue(); function run(){ q.enqueue() }",
  })
  expect(g.edges).toContainEqual(expect.objectContaining({
    from: "app.ts#run", to: "packages/core/index.ts#Queue.enqueue", reason: "name-match",
  }))
  expect(calls(g, "run")).toEqual([])
})

test("shop keeps its links and unlinked references, only two Express replies leave the unresolved count", () => {
  const g = indexProject("test/fixtures/shop")
  expect(g.stats).toMatchObject({
    files: 10, nodes: 23, edges: { sure: 11, unsure: 1 }, unlinkedReferences: 0, unresolvedMemberCalls: 6,
  })
  expect(g.stats.callSites).toEqual([
    { file: "server.js", unresolved: [4, 5, 6] },
    { file: "src/cart.js", unresolved: [3] },
    { file: "src/legacy.js", unresolved: [5, 9] },
  ])
  expect(g.unresolved).toEqual([{
    name: "find", reason: "builtin-name", candidates: ["src/hub.js#hub.find"], sites: [{ from: "src/legacy.js#scan", line: 9 }],
  }])
  expect(g.nodes.filter(n => n.file === "src/items.js").flatMap(n => n.externalCalls)).toEqual([
    { module: "express", name: "res.json", count: 1, lines: [4] },
    { module: "express", name: "res.end", count: 1, lines: [8] },
  ])
})
