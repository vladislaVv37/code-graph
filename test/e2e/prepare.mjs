// Prepares the projects of the browser tests: a clean copy of the fixture test/fixtures/shop in .tmp/e2e-shop, and the
// generated project over the canvas budget in .tmp/e2e-big.
import { cpSync, mkdirSync, rmSync } from "node:fs"
import { makeBigProject } from "./big-project.mjs"

const target = ".tmp/e2e-shop"
rmSync(target, { recursive: true, force: true })
mkdirSync(".tmp", { recursive: true })
cpSync("test/fixtures/shop", target, { recursive: true })
makeBigProject(".tmp/e2e-big")
