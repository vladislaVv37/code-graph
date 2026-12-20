# Code Graph

[![CI](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml/badge.svg)](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml)

Code Graph is a local tool that builds a function-level call graph of a JavaScript or TypeScript project and shows, for a function you pick, what leads to it and what it uses: the functions that call it or pass it on as a value, directly or through other functions, the entry points (routes, scripts, exports) those paths start from, and the functions it calls. It reads the source and runs nothing, so it follows only what the source shows: [What it does not see](#what-it-does-not-see) lists the calls it misses. You see the result in the terminal or as a graph in the browser.

![The blast radius of a function, drawn in the browser](docs/images/blast-radius.png)

## Requirements

- Node.js 22.12 or newer, or a 20.x release from 20.19 on.
- For the graph in the browser: a current Chromium-based browser (Chrome, Edge) and a window at least 1100 px wide.
- The project you look at is written in JavaScript or TypeScript (`.js`, `.cjs`, `.mjs`, `.jsx`, `.ts`, `.cts`, `.mts`, `.tsx`). It does not have to be built, and nothing in it is run.
- Install the dependencies of that project first if you can (`npm install`, or what the project uses). The tool works without them. With `node_modules` in place it also reads the type declarations of the packages, so it can tell what a value is in many places where it had only a name to go by. One measurement, on an open source project of 840 files, a monorepo of 13 packages (three runs in each state, Node 24 on a Windows 11 laptop): with the dependencies installed the unsure links went from 1 520 to 120 and the sure links from 13 006 to 18 434. Of the 5 430 sure links that are new (2 old ones are gone), 5 005 join two packages of the monorepo, which the tool follows there only through `node_modules`. The count of unresolved method calls fell from 15 228 to 561, mostly because calls into packages are now seen as such, not because that many links were found. Indexing took about 13 seconds instead of 9.

## Install

Code Graph is not on npm yet. Install it from a copy of this repository:

```
git clone https://github.com/vladislaVv37/code-graph.git
cd code-graph
npm install
npm run build
```

Then run it from the repository folder as `node dist/cli/main.js ...`, or run `npm link` once to get the `codegraph` command in every folder:

```
npm link
codegraph --help
```

## Use

The examples below are run from the repository folder against the small sample project in it, `test/fixtures/shop`. Put the folder of your project in its place. Without a folder, the current folder is used. Without `npm link`, write `node dist/cli/main.js` where the examples say `codegraph`.

`codegraph --help` prints the list of commands and flags.

### serve: the graph in the browser

`codegraph serve [dir] [--no-open] [--port n]` indexes the project, starts a local server and opens the graph in the browser. `codegraph [dir]` does the same.

```
codegraph serve test/fixtures/shop
```

It prints the address and opens it in the system's default browser:

```
Code Graph is running at http://127.0.0.1:4517 (Ctrl+C to stop)
```

The port is 4517 unless it cannot be used (another program has it, or the system has reserved it); then a free port is used, and the printed address says which. `--port n` asks for another port and falls back in the same way (`--port 0` for any free one). `--no-open` does not open the browser; open the printed address yourself. The server runs until you press Ctrl+C.

### blast: the blast radius in the terminal

`codegraph blast <query> [dir] [--json] [--no-unsure]` prints what a function affects, the entry points it can be reached from and the functions that lead to it, and how many functions it uses.

```
codegraph blast priceOf test/fixtures/shop
```

```
priceOf  src/price.js:3-5
Affected: 3 entry points and 4 functions
In test files: 1
Uses: 2 functions

Entry points:
  route   GET /items
  script  bin/report.js
  script  server.js
Callers:
  1  <module>   bin/report.js:1
  1  total      src/cart.js:2
  1  listItems  src/items.js:3
  1  <module>   test/price.test.js:1
  2  <module>   server.js:1
```

The summary counts nodes of the graph, not only functions: a method, a class and the top-level code of a file (`<module>`) are nodes too. Here the `4 functions` are `total`, `listItems` and the top-level code of `bin/report.js` and of `server.js`; `In test files: 1` is the top-level code of `test/price.test.js`, counted apart. `Uses` counts the nodes the function reaches in the other direction; the text gives their number, `--json` gives the list.

The callers are all nodes from which a chain of links leads to the function, at any distance. A caller at distance 1 calls it or passes it on as a value (hands it to `map`, registers it as a route handler); the list does not tell the two apart. When the selection is the top-level code of a file that runs code as it is loaded, the top-level code of a file that imports it is a caller at distance 1 as well; a file runs code as it is loaded when its top-level code calls something or loads a file that does. The number in front of a caller is its distance: the smallest number of links from it to the function, unsure links included unless `--no-unsure` is given. A `?` at the end of a line means that it is reached only through unsure links (see "What it does not see"); a caller without `?` has a path of sure links, which can be longer than the distance shown. At most 30 callers are listed; the counts cover all of them.

The query is a function name (`priceOf`, `Store.save` or just `save`), a node id (`"src/cart.js#total"`) or an entry point (`"GET /items"`, `bin/report.js`). When a name or a label matches several functions or entry points that stand for different functions (two functions of one name, two routes with one label, a function and an entry point of the same name), the command lists their ids, each with its file and line; run it again with one of them:

```
codegraph blast total test/fixtures/shop
codegraph blast "src/cart.js#total" test/fixtures/shop
```

An id is taken as it is. A name and a label are looked up together. What stands for the same functions counts once, and a match whose functions are all part of another match is not listed apart: a function exported from the entry file of a package and its entry point are one match, and the name of an exported class gives its entry point, which stands for the class and all its methods, so the report covers them together.

- `--no-unsure` follows sure links only.
- `--json` prints the whole report as JSON.

Every run indexes the project again, which takes seconds on a large one; the query itself takes milliseconds. Nothing is kept between runs, and no command reads the file that `index --out` writes.

Exit codes:

- `0`: the report is printed.
- `1`: an error: the folder does not exist or holds no JavaScript or TypeScript files, the arguments are wrong, or `codegraph.config.json` cannot be read or names an entry point that is not there.
- `2`: the query matches nothing, or several functions or entry points.

The other commands end with `0` or `1` in the same way; `index` also ends with `1` when the file named with `--out` cannot be written, and `serve` when the server cannot start.

### index: the counts of the graph

`codegraph index [dir] [--json] [--out file]` indexes the project and prints the counts of the graph.

```
codegraph index test/fixtures/shop
```

```
Files                    10
Nodes                    23
Sure links               11
Unsure links             1
Entry points             route 2, script 2
Dynamic calls            0
Unresolved method calls  8
Unresolved imports       0
References to non-nodes  0
Skipped files            0
Time, ms                 425
```

The rows from "Dynamic calls" to "Skipped files" count what the tool could not follow; "What it does not see" below says what they mean. Their units differ: calls in the code for "Dynamic calls", "Unresolved method calls" and "References to non-nodes" (each call counts, also several on one line), a file and a module path it imports for "Unresolved imports", files for "Skipped files". "Unresolved method calls" counts every method call on a value of unknown type that gave no link, also the calls that could only go into a package or a built-in object (`res.send()`), so it is large in most projects and is not the number of missing links.

- `--json` prints the whole graph as JSON instead.
- `--out file` also writes the graph as JSON to that file, relative to the current folder:

```
codegraph index test/fixtures/shop --out shop-graph.json
```

The JSON of the graph holds the absolute path of the project folder (`root`), the paths of all files, the names and signatures of all functions, the first sentence of the comment above each and hashes of their text. The report of `blast --json` holds the same for the functions in it, without the folder path. Look at such a file before you share it.

### --ignore, for every command

`--ignore <glob>` leaves out the files and folders the mask matches. The mask is matched against paths from the project folder, such as `src/legacy/**`. Repeat the flag for several masks, and put the mask in quotes so that the shell does not expand it:

```
codegraph index test/fixtures/shop --ignore "test/**"
```

## The screen

- **Click** a function, a file, a folder or an entry point: everything outside its blast radius goes into shadow, and the strip under the header shows the summary (`Affected: 3 entry points and 4 functions`, `In test files: 1`, `Uses: 2 functions`). Click an empty place to clear it.
- In the overview, **double click a file or a folder** to open or close it. When a project has more than 40 files, the first view shows folders.
- **Double click a function** to open the code panel: its code, its callers and the functions it calls (click a name to select it), its calls into packages and an `Open in VS Code` link. A function that passes this one on as a value is listed among the callers too; a name carries `?` only when every link between the two is unsure. If the file changed after indexing, the panel says so and offers Refresh.
- **Search**: `/` or Ctrl+K moves to the search field. Type part of the name of a function, a file or a route, move through the hits with the arrow keys and press Enter. A function or an entry point opens its full beam, a file is selected in the overview; what you picked is brought into sight, also when you pick it a second time. An entry point with more than 40 functions is selected in the overview, like a file.
- **Esc** closes the code panel; the next Esc clears the selection.
- **Show full beam** draws only the selection, what leads to it and what it uses. A node `N more above` or `N more below` adds the whole next layer when you click it, however many nodes it holds; `Overview` in the header goes back. The button works while the selection has at most 40 nodes.
- **Sure links only** computes the shadow and the summary from sure links alone. In the full beam the unsure links, and what is reached only through them, leave the canvas as well. In the overview they stay drawn: a dashed link between two nodes that are still lit is then not part of the result, and the number on a link between files still counts its unsure links.
- **Hide tests** takes test files off the canvas and out of the search.
- **Collapse all** closes the files and folders you opened and the extra layers of a beam.
- **Refresh** indexes the project again and keeps what you opened.

The marks:

- A solid link is a sure one: the tool found the declaration the call refers to. A **dashed link** is unsure: the call was matched by the name of a method alone, or it may go to the method of the same name in a class that extends or implements the one the call names, so it may go to this function or to another one. A link between two files or folders is dashed only when every link it stands for is unsure.
- A **number on a link** is how many links of the graph it stands for: a link between two files or folders joins all the links between their functions.
- The **number of functions on a file** counts its functions, methods and classes, not its top-level code; the summary counts the top-level code of a file as well.
- The **warning sign** on a function means it makes dynamic calls (`obj[name]()`, `eval`, `require(variable)`), whose target cannot be determined; hold the pointer on it to see how many. Method calls that gave no link for want of a type do not set it.
- `▶` marks an entry point, and on a file, how many entry points it holds.
- The **health badge** at the right of the header shows `✓` or `⚠` with the number of warnings: imports that were not found, references to values that are not functions of the graph, skipped files. Click it for the list. It counts neither the dynamic calls nor the method calls that gave no link, so `✓` says that there is no warning of these three kinds, not that every call was followed.

## What it does not see

The graph comes from reading the source, not from running it. To trust the numbers, know where the reading stops.

- **A call the tool cannot follow gives no link, and a link it has only a name for is drawn dashed.** Where it knows what it left out, it says so: the `Not counted` line of the summary counts the places where a call by name was dropped although one of the functions it could go to is the selection or leads to it, and the health badge counts the imports it did not find and the references it could not link. `Not counted` counts places in the code (a function and a line) for each method name, not calls and not missing callers: two calls of the same name on one line count once, calls of two names on one line count twice, and the place may lie in a function that is already counted as affected.
- **Calls by name on a value without a type** (`x.save()` where nothing tells what `x` is): when one to five functions of the project have that name as a method or a property, each gets a dashed (unsure) link. A name like a built-in method (`get`, `find`, `push`) or more than five candidates give no link; the call is counted under "Unresolved method calls", and in `Not counted` when it could reach the selection. A call whose name no function of the project has (`res.send()`) gives no link either, and it is counted under "Unresolved method calls" as well.
- **Dynamic calls** (`obj[name]()`, `require(variable)`, `import(variable)`, `eval`, `new Function`) give no link. The function that makes them carries the warning sign.
- **A function that reaches the call as a value** gives no link: one returned by a hook or a factory (`const t = useLabels(); t()`), a closure, a value from React context, a variable that gets its function in a later assignment or by a condition (`const f = a ?? b; f()`). The health badge counts such calls under "References to non-nodes"; a value read with React's own `useContext` is not counted. The wrappers described under "Where a sure link says more than the code does" are the exception.
- **A file loaded inside a function** (`const load = () => import("./reports.js")`, or `require("./reports.js")` in the body of a function): the load is recorded for the file, not for the function. What `reports.js` runs when it is loaded is then reached from the top-level code of the loading file, and not from `load` and the routes or scripts that call it.
- **CommonJS** (`require`, `exports`, `module.exports`) is followed in `.js` and in `.ts` files, with these exceptions: an object made with `new` from a required class (its methods are matched by name), the value a call returned (`require("./db").open().get()`), `Object.assign(module.exports, …)`, chained assignments (`exports.a = exports.b = fn`, `module.exports = exports = fn`), exports under a computed key (`exports[name] = fn`), and names taken apart from a variable that holds a required module (`const m = require("./x"); const { a } = m`).
- **Methods of an unnamed class** (`new class { … }`) and of an object returned by a function that is not itself in the graph, such as one called on the spot (`(() => ({ run() {} }))()`), are not functions of the graph: a call to one gives no link. The health badge counts such calls under "References to non-nodes". The methods of an object returned by a named function are in the graph.
- **The `exported` field** of a function in the JSON graph and the entry points of the kind `export` read ES exports and the CommonJS exports of `.js` files. CommonJS exports written in a `.ts` file do not count there.
- **Only the root config file and the files it `extends`** are read: path aliases defined only in a config file that the root one points to with `references`, or in a subfolder, give no link. An import through such an alias is reported as not found when the alias starts with `@/`, `~/` or `#`; an alias of another shape (`@lib/util`) looks like the name of a package: the call is listed among the calls into packages, and nothing counts it as a warning.
- **Routes are found by the shape of the call.** Outside test files, a call `x.get("/path", handler)` counts as a route when the path is written as a string that starts with `/` and at least one handler is a function of the project, named or written in place; so do `post`, `put`, `patch`, `delete`, `options`, `head` and `all`. A route whose path is put together at run time, or whose only handler comes from a package (`app.get("/files", express.static("public"))`), is not found. A call of the same shape that is no route counts too: a request mock such as MSW's `http.get("/api/user", resolver)`, or `map.get("/key", fallback)` with a function of the project as the second argument. The `ignore` and `testFiles` masks of `codegraph.config.json` take such files out.
- **A script is a file that is run directly:** one named in `bin` or after `node`, `tsx` or `ts-node` in a script of `package.json`, one that starts with a `#!` line that names node, or a file that no other file imports and that lies in a folder named `bin` or `scripts` or calls something at its top level. Test files and the config and setup files of tools (`*.config.*`, `jest.setup.*`, `vitest.setup.*`, `setupTests.*`, names that start with a dot) are not scripts. A file that another file imports only for its types (`import type`) counts as imported.
- **Frameworks that find code by file name or by decorator give no entry points.** The tool finds routes of the Express shape, scripts, the exports of a package and the entry points you list in `codegraph.config.json`. It does not know that Next.js runs the pages and route handlers under `app/` and `pages/`, or that NestJS calls the methods of a class marked `@Controller`. In such a project most functions show `0 entry points`; their callers and the functions they use are found as in any other project. Until the tool has detectors for these frameworks, list such functions in `entryPoints` of `codegraph.config.json`.
- **A monorepo loses the links between its packages when an import by package name does not lead to their source.** Packages of one repository that import each other by package name (`import { add } from "@acme/math"`) are joined by the package manager through `node_modules`. The tool follows such an import when it ends at a source file of the project: the dependencies are installed, and the `package.json` of the imported package (`exports`, `types`, `main`) points at its sources, directly or under a condition named in `customConditions` of the root `tsconfig.json`. In the other cases, without `node_modules` or with a `package.json` that points at a build (the folder `dist` is never read), the import looks like an import of any outside package: a call through it gives no link and is listed among the calls into packages, and nothing counts it as a warning. Then map the names with `paths` in the root `tsconfig.json`.
- **The picture has limits.** The tool lays out at most 40 nodes by itself (functions, or files and folders in the overview). In the overview the rest stays in closed folders; in an expanded file and in a beam it is folded into "more" nodes. Some things come on top of the 40. The top level of a project is always drawn whole: a project with more than 40 files and folders directly in its folder draws all of them. A folder you open draws all its files, every file you expand draws up to 40 of its functions on top (41 when only one more would be left), and a click on a "more" node of a beam adds a whole layer. The frames of the files and the entry points are drawn as well, however many there are. On two open source projects of 662 and 840 files, the full beam of 40 functions was about 5 200 and 5 500 px wide: two and a half windows 1280 px wide at the zoom it opens at. The map in the corner moves the view. A dense folder or a big file opened by hand is not a readable picture: such folders were 7 000 to 21 000 px wide, and the layout of the largest such views, timed apart from the page, took 1 to 4.5 seconds. The way to a function there is the search and the beam.

### Where a sure link says more than the code does

A solid link says that the tool found the declaration a call refers to. It does not say that the call happens on every run. In these shapes a sure link can go to a function that does not run there, or miss the one that does:

- **A CommonJS export assigned more than once** (`exports.pick = function () { … }` and, under a condition, `exports.pick = function () { … }` again): a call of `pick` from another file gets a sure link to each of the two functions, and "Sure links only" keeps both. An assignment inside a function counts even when nothing calls that function. In a `.js` file one mix still loses a caller: with `module.exports = impl` in one place and `module.exports = require("./other")` in another, a call of the exported value gets a link only to what `./other` exports, and `impl` gets none.
- **A function passed to a wrapper and bound to a name** (`const Fast = memo(Component)`, `const save = asyncHandler(saveUser)`, `export default connect(mapState)(Page)`): a use of the name gets a sure link to every function of the project among the arguments. That fits wrappers that call what they are given. The tool does not read what the wrapper does with its arguments: `const run = keepFirst(a, b)` links a call of `run` to `a` and to `b`, and a factory that never calls its argument still gives a link to it. The rule holds where the name is a variable at the top level of a file, an export or a class field; the same line inside a function gives no link and is counted under "References to non-nodes".
- **A variable that holds a function and is assigned again** (`let run = () => 1; if (fast) run = () => 2`): a call of `run` gets a sure link to the first function only.
- **A wrapper of the project used on a route** (`app.get("/a", wrapAsync(handler))`) is counted among the handlers of every route that uses it, so its blast radius holds all those routes.

## Privacy

- The server listens on 127.0.0.1 only and refuses a request whose `Host` or `Origin` header names anything but `127.0.0.1` or `localhost`.
- The tool makes no network requests, and the page loads nothing from the internet.
- It writes nothing into the project it reads. The only file it writes is the one you name with `--out`.

## Configuration

An optional file `codegraph.config.json` in the project folder:

```json
{
  "ignore": ["src/legacy/**"],
  "testFiles": ["**/*.test.*", "e2e/**"],
  "entryPoints": [
    { "file": "src/worker.js", "function": "start", "label": "worker" }
  ]
}
```

- `ignore`: masks of files and folders to leave out, added to those of `--ignore`. Masks are matched against paths from the project folder.
- `testFiles`: masks of test files. They replace the default masks, which match files named `*.test.*` and `*.spec.*` and everything in folders named `__tests__`, `test` or `tests` at any depth. Test files are marked, can be hidden, give no route or script entry points, and are counted apart in the summary.
- `entryPoints`: entry points of your own, of the kind `custom`. `file` is a path from the project folder; `function` is the name of a function in that file as the graph names it (`start`, `Worker.run`), and without it the entry point is the top-level code of the file; `label` is the name shown, the file path by default. Two entries may name the same function under two labels; each is an entry point of its own. An entry point that names no file or function of the graph stops the indexing with an error.

What is always left out:

- the folders `node_modules`, `.git`, `dist`, `build`, `out`, `coverage` and every folder whose name starts with a dot;
- what the `.gitignore` in the project folder lists;
- folders reached through a symbolic link or a junction, and files reached through a symbolic link;
- declaration files (`.d.ts`).

Files named `*.min.js`, `.vue` and `.svelte` files and files over 512 KB are not read either; they are counted as skipped files.

The tool reads `tsconfig.json`, or else `jsconfig.json`, in the project folder, together with the files it `extends`. Their path aliases and compiler settings are used. What they leave unset gets the tool's own settings: the latest language version, and modules resolved the way a bundler does it. A root config file it cannot read or parse is ignored. Other config files are not read: neither the ones the root file points to with `references` nor the ones in subfolders. Path aliases defined only there give no link ("What it does not see" says which of them are reported).

## Platforms

Developed on Windows 11 with Node 24. GitHub Actions checks every push to `main` and every pull request on Windows, macOS and Linux: the unit tests with Node 24 on all three and with Node 22 and 26 on Linux, the packed and installed tool with Node 20 on all three, the browser tests on Linux and Windows. The lowest releases this README names, 20.19.0 for the tool and 22.12.0 for the unit tests, are checked on Linux.

## Development

- `npm run typecheck`: the TypeScript check of the tool and of the web app.
- `npm test`: the unit tests (Vitest). They need Node 22 (22.12 or newer), 24, or 26 and newer. On Node 20 `npm install` warns about the engine of Vitest: the unit tests do not run there, the build and the tool do.
- `npm run e2e`: builds the tool and runs the browser tests (Playwright). It downloads nothing: install Playwright's Chromium once with `npx playwright install chromium` (on Linux `npx playwright install --with-deps chromium`, which also installs the system libraries the browser needs).
- `node scripts/check-package.mjs`: packs the tool, installs the archive into a new folder outside the repository, runs `codegraph index` and `codegraph serve` from there and removes what it made. The last line is `package check: ok` or names the step that failed. On Windows its last step starts the package's `bin` file with Node, because stopping a `.cmd` shim would leave the server running. `npm install` in that folder takes the three dependencies from npm's cache, or from the registry if they are not there.

## License

MIT, see [LICENSE](LICENSE).
