import { describe, expect, test } from "vitest"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildIndex } from "../../src/core/graph/index.js"
import { pathBetween, pathReport } from "../../src/core/graph/path.js"
import { stepChain, stepDescription, trail, trailReport } from "../../src/core/graph/trail.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import type { GraphNode } from "../../src/core/model.js"
import { makeGraph } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

const start = "a.js#start", finish = "a.js#finish", safe = "a.js#safe", other = "a.js#other"
const io = (name = "fetch"): Partial<GraphNode> =>
  ({ externalCalls: [{ module: "<global>", name, count: 1, lines: [10] }] })

test("a route runs middleware first and includes each kind of result at its actual call site", () => {
  const g = indexProject(tree({
    "server.js": [
      "const express = require('express'), app = express()",
      "const { Pool } = require('pg'), pool = new Pool()",
      "const fs = require('node:fs')",
      "function auth(req, res, next) { next() }",
      "function debug(){ console.log('here') }",
      "/** Returns a page of users. More details. */",
      "function findUsers(){ return pool.query('SELECT 1') }",
      "function listUsers(req, res){",
      "  debug()",
      "  const users = findUsers()",
      "  fs.writeFileSync('audit', 'a')",
      "  fetch('/log')",
      "  res.status(200).json(users)",
      "}",
      "app.get('/api/users', auth, listUsers)",
    ].join("\n"),
  }))
  const ix = buildIndex(g)
  const t = trail(ix, "route:GET /api/users")
  expect(t.steps.map(s => [s.id, s.parent, s.onSpine])).toEqual([
    ["server.js#auth", null, false], ["server.js#listUsers", null, true],
    ["server.js#debug", 2, false], ["server.js#findUsers", 2, true],
  ])
  expect(t.counts).toEqual({ steps: 4, onSpine: 2, results: 5, unsureSteps: 0 })
  expect(t.results.map(r => [r.effect.kind, r.effect.lines[0], r.effect.primary, stepChain(t.steps, r.step)])).toEqual([
    ["files", 11, true, [2]], ["network", 12, true, [2]], ["response", 13, true, [2]],
    ["output", 5, false, [2, 3]], ["database", 7, true, [2, 4]],
  ])
  const report = trailReport(ix, t)
  expect(report.entryPoint?.label).toBe("GET /api/users")
  expect(stepDescription(report.nodes[3])).toBe("Returns a page of users.")
  expect(stepDescription(report.nodes[1])).toBe("listUsers(req, res)")
  expect(stepDescription(ix.nodeById.get("server.js#<module>")!)).toBe("top-level code of server.js")
  expect(report.note).toContain("Conditions are not evaluated")
})

test("the spine follows repeated visits, including a cycle and a forward repeat at the depth limit", () => {
  const ix = buildIndex(makeGraph({
    nodes: [start, safe, other, finish], node: { [finish]: io() },
    edges: [[start, safe], [safe, other], [start, other], [other, finish], [other, start]],
  }))
  // Visit safe before the shorter link to other.
  ix.outEdges.get(start)![1].lines = [2]
  const t = trail(ix, start, { maxDepth: 3 })
  expect(t.steps.map(s => [s.id, s.repeat, s.cut])).toEqual([
    [start], [safe], [other], [finish, undefined, true], [start, 1], [other, 3],
  ].map(row => [row[0], row[1], row[2]]))
  expect(t.truncated).toBe(true)
  expect(t.steps.every(s => s.onSpine)).toBe(true)
  const simple = buildIndex(makeGraph({
    nodes: [start, safe, finish], node: { [finish]: io() },
    edges: [[start, safe], [safe, finish], [start, finish]],
  }))
  simple.outEdges.get(start)![1].lines = [10]
  const full = trail(simple, start, { maxDepth: 2 })
  expect(full.truncated).toBe(false)
  expect(full.steps.map(s => s.repeat)).toEqual([undefined, undefined, 4, undefined])
  expect(full.steps.every(s => s.onSpine && !s.cut)).toBe(true)
  expect(full.results).toMatchObject([{ step: 4, alsoFrom: [3] }])
  expect(trailReport(simple, full).nodes.map(n => n.id)).toEqual([start, safe, finish])
})

test("stable line, kind, certainty and id order with a self-edge, a repeated node and a second root", () => {
  const g = makeGraph({
    nodes: [start, other, finish, safe],
    edges: [[start, other, "ref"], [start, finish, "call", "unsure"], [start, start], [start, safe],
      [start, other, "import"], [safe, start]],
  })
  g.edges[4].lines = [1, 4]
  for (const e of g.edges.slice(0, 4)) e.lines = [4]
  const view = () => trail(buildIndex(g), [start, other])
  const first = view()
  expect(first.steps.map(s => s.id)).toEqual([start, other, safe, start, start, finish, other, other])
  expect(first.steps.map(s => s.via?.kind)).toEqual([undefined, "import", "call", "call", "call", "call", "ref", undefined])
  expect(first.steps[1].via?.line).toBe(1)
  expect(first.steps.at(-1)).toMatchObject({ repeat: 2, parent: null })
  expect(first.counts.unsureSteps).toBe(1)
  g.edges.reverse()
  expect(view()).toEqual(first)
  expect(trail(buildIndex(g), start, { includeUnsure: false }).steps.some(s => s.id === finish)).toBe(false)
})

test("output and file reads are fallback effects and ignored files can still lead to a result", () => {
  const root = tree({
    "codegraph.config.json": JSON.stringify({ trailIgnore: ["log*"] }),
    "start.ts": "import { log } from './log'; export function main(){log()}",
    "log.ts": "import { readFile } from 'fs'; import { print } from './print'; export function log(){fetch('/log'); print()}",
    "print.ts": "import {readFile} from 'fs'; export function print(){console.log('hi');readFile('f')}",
  })
  const t = trail(buildIndex(indexProject(root)), "start.ts#main")
  expect(t.steps.map(s => s.onSpine)).toEqual([true, true, true])
  expect(t.results.map(r => r.effect.kind).sort()).toEqual(["files", "output"])
  const before = readFileSync(join(root, "print.ts"), "utf8")
  writeFileSync(join(root, "print.ts"), before.replace("console.log('hi');readFile('f')", ""))
  expect(trail(buildIndex(indexProject(root)), "start.ts#main").counts).toMatchObject({ steps: 3, onSpine: 0, results: 0 })
})

test("the trail of a lazy loader goes through its import site into the loaded file", () => {
  const ix = buildIndex(indexProject(tree({
    "api.js": "async function report(){\nawait import('./boot.js')\n}",
    "boot.js": "function init(){ console.log('ok') }\ninit()",
  })))
  expect(trail(ix, "api.js#report").steps.map(s => [s.id, s.via?.kind, s.via?.line])).toEqual([
    ["api.js#report", undefined, undefined], ["boot.js#<module>", "import", 2], ["boot.js#init", "call", 2],
  ])
})

test("a value read explains a dependency path but does not execute its module again", () => {
  const data = "data.js#<module>"
  const ix = buildIndex(makeGraph({ nodes: [start, data], node: { [data]: io() }, edges: [[start, data, "read"]] }))
  expect(trail(ix, start).counts).toMatchObject({ steps: 1, results: 0 })
  expect(pathBetween(ix, start, data)).toMatchObject({ found: true, steps: [
    { id: start, via: null }, { id: data, via: { kind: "read" } },
  ] })
})

test("the steps budget ends a deep chain without recursion and does not mark an exact fit as truncated", () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => "a.js#f" + i)
  const ix = buildIndex(makeGraph({ nodes, edges: nodes.slice(1).map((n, i) => [nodes[i], n]), node: { [nodes.at(-1)!]: io() } }))
  const standard = trail(ix, nodes[0])
  expect(standard.steps).toHaveLength(13)
  expect(standard.steps.at(-1)?.cut).toBe(true)
  const limited = trail(ix, nodes[0], { maxDepth: 10000 })
  expect(limited.truncated).toBe(true)
  expect(limited.steps).toHaveLength(400)
  expect(limited.steps.at(-1)?.cut).toBe(true)
  const full = trail(ix, nodes[0], { maxDepth: 10000, maxSteps: 10000 })
  expect(full.truncated).toBe(false)
  expect(full.counts.onSpine).toBe(10000)
  expect(stepChain(full.steps, 10000)).toHaveLength(10000)
  expect(pathBetween(ix, nodes[0], nodes[9999])).toMatchObject({ found: true, certainty: "sure" })
  expect(trail(ix, nodes.slice(-2), { maxSteps: 1 }).truncated).toBe(true)
  expect(trail(ix, nodes.slice(-1), { maxSteps: 1 }).truncated).toBe(false)
})

describe("paths", () => {
  test("a longer sure path wins over a direct guess, without mixing distances or evidence", () => {
    const ix = buildIndex(makeGraph({
      nodes: [start, finish, safe], edges: [[start, finish, "call", "unsure"], [start, safe, "ref"], [safe, finish]],
    }))
    const path = pathBetween(ix, start, finish)
    expect(path).toEqual({ found: true, certainty: "sure", steps: [
      { id: start, via: null }, { id: safe, via: { kind: "ref", certainty: "sure", line: 1 } },
      { id: finish, via: { kind: "call", certainty: "sure", line: 3 } },
    ] })
    ix.outEdges.delete(safe)
    expect(pathBetween(ix, start, finish)).toMatchObject({
      found: true, certainty: "unsure", steps: [{ id: start }, { id: finish, via: { reason: "name-match" } }],
    })
    expect(pathBetween(ix, start, finish, { includeUnsure: false })).toEqual({ found: false, truncated: false })
    expect(pathBetween(ix, [start, finish], finish)).toEqual({ found: true, certainty: "sure", steps: [{ id: finish, via: null }] })
  })

  test("incompatible conditions are not evaluated, an unreachable target and an unfinished search differ", () => {
    const ix = buildIndex(indexProject(tree({
      "a.js": "function start(flag){if(flag) step(flag)}\nfunction step(flag){if(!flag) finish(); start(false)}\nfunction finish(){}\nfunction other(){}",
    })))
    const report = pathReport(ix, pathBetween(ix, start, finish))
    expect(report.note).toContain("Static order")
    expect(report.nodes.map(n => n.name)).toEqual(["start", "step", "finish"])
    expect(pathBetween(ix, start, other)).toEqual({ found: false, truncated: false })
    expect(pathBetween(ix, start, other, { maxVisited: 1 })).toEqual({ found: false, truncated: true })
    expect(pathBetween(ix, finish, start)).toEqual({ found: false, truncated: false })
  })

  test("a shared logger with 500 callers only needs one edge", () => {
    const log = "a.js#logEvent"
    const sources = Array.from({ length: 500 }, (_, i) => "a.js#handler" + i)
    const ix = buildIndex(makeGraph({ nodes: [log, ...sources], edges: sources.map(n => [n, log]) }))
    expect(pathReport(ix, pathBetween(ix, sources[7], log)).nodes.map(n => n.id)).toEqual([sources[7], log])
  })

  test("test code is visited only for a test start, an explicit test target or an opt-in", () => {
    const helper = "t.test.ts#setup"
    const ix = buildIndex(makeGraph({ nodes: [start, helper, finish], files: { "t.test.ts": { isTest: true } },
      edges: [[start, helper, "call", "unsure"], [helper, finish]] }))
    expect(trail(ix, start).steps).toHaveLength(1)
    expect(trail(ix, helper).steps).toHaveLength(2)
    expect(trail(ix, start, { includeTests: true }).steps).toHaveLength(3)
    expect(pathBetween(ix, start, finish).found).toBe(false)
    expect(pathBetween(ix, start, helper).found).toBe(true)
    expect(pathBetween(ix, helper, finish).found).toBe(true)
    expect(pathBetween(ix, start, finish, { includeTests: true }).found).toBe(true)
  })
})
