import { expect, test } from "vitest"
import { blastRadius } from "../../src/core/graph/blast.js"
import { buildIndex } from "../../src/core/graph/index.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { edgeList } from "./helpers/graph.js"
import { tree } from "./helpers/tree.js"

test("repeated calls share implementation lookups without merging methods or receiver types", () => {
  const root = tree({ "task.ts": [
    "interface Task { run(): void; stop(): void }",
    "interface Local extends Task { here: boolean }",
    "class Here implements Local { here = true; run() {} stop() {} }",
    "class Away implements Task { run() {} stop() {} }",
    "export function all(t: Task) { t.run() }",
    "export function local(t: Local) {",
    ...Array(30).fill("  t.run()"),
    "  t.stop()",
    "}",
  ].join("\n") })
  let lookups = 0
  const graph = indexProject(root, { detectors: [{ name: "measure", detect({ table }) {
    const lookup = table.byDeclaration
    table.byDeclaration = decl => {
      const node = lookup(decl)
      if (node?.name === "Here.run") lookups++
      return node
    }
    return []
  } }] })
  expect(edgeList(graph)).toEqual([
    "task.ts#all -> task.ts#Away.run call unsure dispatch",
    "task.ts#all -> task.ts#Here.run call unsure dispatch",
    "task.ts#local -> task.ts#Here.run call unsure dispatch",
    "task.ts#local -> task.ts#Here.stop call unsure dispatch",
  ])
  expect(graph.edges[2].lines).toEqual(Array.from({ length: 30 }, (_, i) => i + 7))
  expect(lookups).toBeLessThanOrEqual(2)
})

test("a call through an interface reaches a typed object in another file", () => {
  const g = indexProject(tree({
    "repo.ts": "export interface Repo { save(): void }\n",
    "memory.ts": 'import type { Repo as Storage } from "./repo"\nexport const memory: Storage = { save() {} }\n',
    "run.ts": 'import type { Repo } from "./repo"\nexport function go(repo: Repo) { repo.save() }\n',
  }))
  expect(edgeList(g)).toEqual(["run.ts#go -> memory.ts#memory.save call unsure dispatch"])
  expect(g.edges[0].lines).toEqual([2])

  const index = buildIndex(g)
  const targets = ["memory.ts#memory.save"]
  expect(blastRadius(index, targets).upstream).toEqual([{ id: "run.ts#go", distance: 1, viaUnsure: true }])
  expect(blastRadius(index, targets, { includeUnsure: false }).upstream).toEqual([])
})

test("function properties implement a property signature, without matching unrelated objects by name", () => {
  const g = indexProject(tree({
    "send.ts": `interface Channel { send: () => void }
export const one: Channel = { send: () => {} }
export const two: Channel = { send: function () {} }
export const plain = { send() {} }
export function go(channel: Channel) { channel.send() }
`,
    "other.ts": "interface Channel { send: () => void }\nexport const other: Channel = { send() {} }\n",
  }))
  expect(edgeList(g)).toEqual([
    "send.ts#go -> send.ts#one.send call unsure dispatch",
    "send.ts#go -> send.ts#two.send call unsure dispatch",
  ])
})

test("satisfies supplies a dispatch target while a direct call stays sure", () => {
  const g = indexProject(tree({ "job.ts": `interface Job { run(): void }
const daily = { run() {} } satisfies Job
const weekly: Job = { run() {} }
export function direct() { daily.run() }
export function go(job: Job) { job.run() }
export function mixed(job: Job & typeof daily) { job.run() }
` }))
  expect(edgeList(g)).toEqual([
    "job.ts#direct -> job.ts#daily.run call sure",
    "job.ts#go -> job.ts#daily.run call unsure dispatch",
    "job.ts#go -> job.ts#weekly.run call unsure dispatch",
    "job.ts#mixed -> job.ts#daily.run call sure",
    "job.ts#mixed -> job.ts#weekly.run call unsure dispatch",
  ])
})

test("object type aliases with identical members have separate implementations", () => {
  const g = indexProject(tree({ "view.ts": `type View = { draw(): void }
type Other = { draw(): void }
const screen: View = { draw() {} }
const paper = { draw() {} } satisfies Other
export function go(view: View) { view.draw() }
` }))
  expect(edgeList(g)).toEqual(["view.ts#go -> view.ts#screen.draw call unsure dispatch"])
})

test("a base interface reaches both classes and objects through derived interfaces", () => {
  const g = indexProject(tree({ "repo.ts": `interface Repo { save(): void }
interface Named extends Repo { name: string }
interface Remote extends Named { save(): void }
class Disk implements Repo { save() {} }
const local: Named = { name: "local", save() {} }
const remote: Remote = { name: "remote", save() {} }
export function go(repo: Repo) { repo.save() }
` }))
  expect(edgeList(g)).toEqual([
    "repo.ts#go -> repo.ts#Disk.save call unsure dispatch",
    "repo.ts#go -> repo.ts#local.save call unsure dispatch",
    "repo.ts#go -> repo.ts#remote.save call unsure dispatch",
  ])
})

test("return and nested property types supply targets only for methods already in the graph", () => {
  const g = indexProject(tree({ "store.ts": `interface Store { read(): number }
function create(): Store { return { read() { return 1 } } }
const options: { store: Store } = { store: { read: () => 2 } }
const others: Store[] = [{ read() { return 3 } }]
export function go(store: Store) { return store.read() }
` }))
  expect(edgeList(g)).toEqual([
    "store.ts#go -> store.ts#create.read call unsure dispatch",
    "store.ts#go -> store.ts#options.store.read call unsure dispatch",
  ])
})

test("an inherited method on one interface does not reach objects of its sibling", () => {
  const g = indexProject(tree({ "driver.ts": `interface Driver { start(): void }
interface Local extends Driver { kind: "local" }
interface Remote extends Driver { kind: "remote" }
const here: Local = { kind: "local", start() {} }
const there: Remote = { kind: "remote", start() {} }
export function all(driver: Driver) { driver.start() }
export function go(driver: Local) { driver["start"]() }
` }))
  expect(edgeList(g)).toEqual([
    "driver.ts#all -> driver.ts#here.start call unsure dispatch",
    "driver.ts#all -> driver.ts#there.start call unsure dispatch",
    "driver.ts#go -> driver.ts#here.start call unsure dispatch",
  ])
})

test("the receiver can name an interface inherited in a declaration file outside the graph", () => {
  const g = indexProject(tree({
    "api.d.ts": "interface Base { send(): void }\nexport interface Service extends Base {}\n",
    "send.ts": `import type { Service } from "./api"
const mail: Service = { send() {} }
export function go(service: Service) { service.send() }
`,
  }))
  expect(edgeList(g)).toEqual(["send.ts#go -> send.ts#mail.send call unsure dispatch"])
})

test("a named object type can have a class and a derived interface that redeclares its method", () => {
  const g = indexProject(tree({ "job.ts": `type Job = { run(): void }
interface Batch extends Job { run(): void }
class Daily implements Job { run() {} }
const weekly: Batch = { run() {} }
export function go(job: Job) { job.run() }
` }))
  expect(edgeList(g)).toEqual([
    "job.ts#go -> job.ts#Daily.run call unsure dispatch",
    "job.ts#go -> job.ts#weekly.run call unsure dispatch",
  ])
})

test("a nullable annotation identifies the contract but a union of different contracts does not", () => {
  const g = indexProject(tree({
    "tsconfig.json": '{ "compilerOptions": { "strictNullChecks": true } }',
    "sink.ts": `interface Sink { flush(): void }
interface Other { flush(): void }
const known: Sink | null = { flush() {} }
const ambiguous: Sink | Other = { flush() {} }
export function go(sink: Sink) { sink.flush() }
`,
  }))
  expect(edgeList(g)).toEqual(["sink.ts#go -> sink.ts#known.flush call unsure dispatch"])
})

test("typed dispatch keeps more than five implementations even for a built-in method name", () => {
  const names = ["a", "b", "c", "d", "e", "f"]
  const g = indexProject(tree({ "cache.ts": [
    "interface Cache { get(): string }",
    ...names.map((name) => `const ${name}: Cache = { get() { return "${name}" } }`),
    "export function read(cache: Cache) { return cache.get() }",
    "",
  ].join("\n") }))
  expect(edgeList(g)).toEqual(names.map((name) => `cache.ts#read -> cache.ts#${name}.get call unsure dispatch`))
  expect(g.stats.unresolvedMemberCalls).toBe(0)
})
