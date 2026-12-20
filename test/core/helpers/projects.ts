/** Small projects shared by the entry point, search and command line tests; pass them to `tree`. */

const express = (routes: string, handlers: string[]) =>
  `const express = require("express")\nconst app = express()\n${routes}${handlers.map((h) => `function ${h}(req, res) {}\n`).join("")}`

/** One function under two config labels. */
export const TWO_LABELS = {
  "job.ts": "export function step() {}\nexport function run() { step() }\n",
  "codegraph.config.json": JSON.stringify({ entryPoints: [
    { file: "job.ts", function: "run", label: "nightly" },
    { file: "job.ts", function: "run", label: "manual" },
  ] }),
}

/** Two routes `GET /users`, handled by `first` and by `second`. */
export const TWO_ROUTES = {
  "server.js": express('app.get("/users", first)\napp.get("/users", second)\n', ["first", "second"]),
}

/** Two routes `GET /users` and a route whose path is literally `/users~2`. */
export const TILDE_ROUTE = {
  "server.js": express('app.get("/users", first)\napp.get("/users", second)\napp.get("/users~2", tilde)\n', ["first", "second", "tilde"]),
}

/** `GET /users` declared twice with one handler and once with another. */
export const REPEATED_ROUTE = {
  "server.js": express('app.get("/users", first)\napp.get("/users", first)\napp.get("/users", second)\n', ["first", "second"]),
}
