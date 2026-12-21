import { expect, test } from "vitest"
import { buildReport } from "../../src/core/changes/report.js"
import { indexProject } from "../../src/core/indexer/indexProject.js"
import { tree } from "./helpers/tree.js"

const index = (files: Record<string, string>) => indexProject(tree(files))
const ids = (files: Record<string, string>) => index(files).entryPoints.map(e => e.id)

test("test-only imports keep a running script and its edges, including with custom test masks", () => {
  const src = { "app.ts": "function boot() {}\nboot()", "codegraph.config.json": '{"testFiles":["checks/**"]}' }
  const after = index({ ...src, "checks/start.ts": "import '../app'" })
  expect(after.entryPoints.map(e => e.id)).toEqual(["script:app.ts"])
  expect(after.edges).toContainEqual(expect.objectContaining({ kind: "import", from: "checks/start.ts#<module>", to: "app.ts#<module>" }))
  expect(buildReport(index(src), after, null, null).entryPoints.removed).toEqual([])
  expect(ids({ ...src, "checks/start.ts": "import '../app'", "other.ts": "import './app'" })).toEqual([])
})

test("a package can expose index.js without a main, but an explicit export map wins", () => {
  const files = { "index.js": "module.exports = require('./impl')", "impl.js": "module.exports = function factory() {}" }
  expect(ids({ ...files, "package.json": '{"name":"lib"}' })).toContain("export:impl.js#module.exports")
  expect(ids(files)).not.toContain("export:impl.js#module.exports")
  expect(ids({ ...files, "package.json": '{"exports":{}}' })).not.toContain("export:impl.js#module.exports")
})

test("workspace package paths are relative to the right manifest and cannot escape it", () => {
  const packages = {
    "packages/a/package.json": '{"main":"dist/index.js", "bin":"bin.js"}',
    "packages/a/src/index.ts": "export function render() {}",
    "packages/a/bin.js": "const version = 1",
    "packages/b/package.json": '{"exports":"./more.js"}',
    "packages/b/more.js": "export class Runner { start() {} }",
    "packages/private/package.json": '{"main":"index.js"}',
    "packages/private/index.js": "export function internal() {}",
    "packages/bad/package.json": '{"main":"../../other.js"}',
    "other.js": "export function outside() {}",
  }
  const want = ["export:packages/a/src/index.ts#render", "export:packages/b/more.js#Runner", "script:packages/a/bin.js"]
  expect(ids({ ...packages, "package.json": '{"workspaces":{"packages":["packages/*","!packages/private"]}}' })).toEqual(want)
  expect(ids({ ...packages, "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - '!packages/private'\n" })).toEqual(want)
  expect(ids({ ...packages, "package.json": '{"workspaces":["packages/a"]}' })).toEqual([want[0], want[2]])
})

test("chained routers keep their own mounts through aliases and re-exports", () => {
  const src = {
    "articles.ts": "import {Router} from 'express'\nconst r=Router()\nr.get('/articles',function list(){})\nexport default r",
    "router.ts": "import {Router} from 'express'\nimport r from './articles'\nexport default Router().use(r)",
    "app.ts": "import {Router} from 'express'\nimport api from './router'\nconst v1=Router().use(api)\nconst v2=Router().get('/ping',()=>{})\nRouter().use('/api',v1).use('/v2',v2)",
  }
  const chained = index(src)
  expect(chained.entryPoints.filter(e => e.kind === "route").map(e => e.label)).toEqual(["GET /api/articles", "GET /v2/ping"])
  const expanded = index({ ...src, "router.ts": src["router.ts"].replace("export default Router().use(r)", "const inner=Router(); inner.use(r); export default inner") })
  expect(buildReport(expanded, chained, null, null).entryPoints).toEqual({ added: [], changed: [], removed: [] })
})

test("inline mounts and CommonJS router chains compose without joining unrelated router instances", () => {
  const routes = ids({
    "api.js": "const r = require('express').Router; module.exports = r().get('/list', () => {})",
    "app.js": "const r = require('express').Router; r().use('/api',r().use('/v1',require('./api'))).use('/other',r().get('/x',()=>{}))",
  })
  expect(routes.filter(id => id.startsWith("route:"))).toEqual(["route:GET /api/v1/list", "route:GET /other/x"])
})

test("Next route handlers are entry points even without module calls, components are not scripts", () => {
  const src = {
    "app/api/chat/route.ts": "const x='ok'.trim()\nexport function GET(){return x}",
    "app/api/post/route.ts": "export function POST(){return 1}",
    "components/ui/dead.ts": "const t='hi'.trim(); export const unused=()=>t",
  }
  expect(ids(src)).toEqual(["route:GET /api/chat", "route:POST /api/post"])
  expect(ids({
    "package.json": '{"dependencies":{"next":"16"}}',
    "src/app/(account)/[user]/page.tsx": "export default function User(){ return <div/> }",
    "src/app/api/[id]/route.ts": "export { get as GET } from '../../../handlers'; export const runtime = 'nodejs'",
    "src/handlers.ts": "export function get(){return 1}",
    "src/components/Button.tsx": "const t='a'.trim(); export default function Button(){return <div>{t}</div>}",
    "src/app/_ignore/route.ts": "export function GET(){}",
    "src/pages/api/users.ts": "export default function users(){}",
    "src/pages/about/index.tsx": "export default function About(){return null}",
    "src/pages/_app.tsx": "export default function App(){return null}",
    "scripts/task.ts": "run()",
  })).toEqual(["route:ALL /api/users", "route:GET /[user]", "route:GET /about", "route:GET /api/[id]", "script:scripts/task.ts"])
  expect(ids({ "components/worker.js": "work()", "pages/info.js": "export default function info(){}" })).toEqual(["script:components/worker.js"])
})

test("Next and package entries require runtime exports even across aliases", () => {
  const files = {
    "package.json": '{"dependencies":{"next":"16"},"main":"index.js"}',
    "lib.ts": "export function fetchItems(){}\nexport function saveItem(){}",
    "index.ts": "export type {fetchItems as GET} from './lib'\nexport {saveItem as POST} from './lib'",
    "app/api/items/route.ts": "export {GET, POST} from '../../../index'\nexport type {fetchItems as PUT} from '../../../lib'",
  }
  expect(ids(files)).toEqual(["export:lib.ts#saveItem", "route:POST /api/items"])
})

test("a barrel may forward both type-only and runtime wildcard exports", () => {
  expect(ids({
    "package.json": '{"main":"index.js","dependencies":{"next":"16"}}',
    "read.ts": "export function GET(){}",
    "write.ts": "export function POST(){}",
    "index.ts": "export type * from './read'\nexport * from './write'",
    "app/api/route.ts": "export * from '../../index'",
  })).toEqual(["export:write.ts#POST", "route:POST /api"])
})

test("standalone Next detection uses real exports, including re-exports, and skips examples in comments", () => {
  const base = {
    "components/worker.ts": "boot()",
    "lib.ts": "export function handler(){}",
    "app/page.tsx": "export default function Home(){return <div/>}",
  }
  expect(ids({ ...base, "app/api/route.ts": "// export function GET() {}" })).toEqual(["script:components/worker.ts"])
  expect(ids({ ...base, "app/api/route.ts": "export {handler as GET} from '../../lib'" }))
    .toEqual(["route:GET /", "route:GET /api"])
})
