# Code Graph

[![CI](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml/badge.svg)](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml)

Code Graph is a local tool that builds a function-level call graph of a JavaScript or TypeScript project and shows, for a function you pick, what leads to it and what it uses: the functions that call it or pass it on as a value, directly or through other functions, the entry points (routes, scripts, exports) those paths start from, and the functions it calls. It reads the source and runs nothing, so it follows only what the source shows: [What it does not see](#what-it-does-not-see) lists the calls it misses. You see the result in the terminal or as a graph in the browser.

Use `codegraph diff` to see which functions changed since a commit or a saved snapshot, what they affect and which checks found something new.

![The blast radius of a function, drawn in the browser](docs/images/blast-radius.png)

## Requirements

- Node.js 22.12 or newer, or a 20.x release from 20.19 on.
- Git is optional. Without it you can compare the project with a saved snapshot.
- For the graph, use a current Chromium-based browser such as Chrome or Edge. The header wraps on narrow screens.
- The project you look at is written in JavaScript or TypeScript (`.js`, `.cjs`, `.mjs`, `.jsx`, `.ts`, `.cts`, `.mts`, `.tsx`). It does not have to be built, and nothing in it is run.
- Install the dependencies of that project first if you can (`npm install`, or what the project uses). The tool works without them. With `node_modules` in place it also reads the type declarations of the packages, so it can tell what a value is in many places where it had only a name to go by. In a benchmark of the original call graph implementation, we indexed an open source monorepo of 840 files and 13 packages three times in each state with Node 24 on Windows 11. With dependencies installed, the unsure links went from 1 520 to 120 and the sure links went from 13 006 to 18 434. Of the 5 430 sure links that are new (2 old ones are gone), 5 005 join two packages of the monorepo, which the tool follows there only through `node_modules`. The count of unresolved method calls fell from 15 228 to 561, mostly because calls into packages are now seen as such, not because that many links were found. Indexing took about 13 seconds instead of 9.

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

`codegraph help`, `codegraph -h` and `codegraph --help` list the commands and flags. `codegraph -v` and `codegraph --version` print the installed version. A flag that does not apply to the chosen command is an error.

### serve: the graph in the browser

`codegraph serve [dir] [--no-open] [--port n] [--no-changes]` indexes the project, starts a local server and opens the graph in the browser. `codegraph [dir]` does the same. Use `--no-changes` to defer the first comparison until you press **Compare** or pick an earlier state.

```
codegraph serve test/fixtures/shop
```

During indexing, `serve` writes progress to standard error. From 50 source files up it also lists up to three of the largest top-level folders before loading TypeScript. This helps you spot unrelated files to exclude with `--ignore`. Once the server is ready it prints the address to standard output and opens the page in the default browser.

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

A caller is a node with a path to the selection. At distance 1 it can call the function, pass it to another function or register it as a handler. A module can also have a caller that loads it with an import, `require(…)` or `import(…)`. These load links follow files that execute code on load, including files that only import another such file.

For a file that exports data, try `codegraph blast "src/config.js#<module>"`. A function that reads an imported value gets a `read` link to the file that defines it. The terminal marks direct readers with `(reads data)`. A load from the same node to the same file already carries that dependency. The **Direct import sites** list shows where other files import the module, including unused imports and those marked `type only`. Listing an import by itself does not add a caller. JSON includes all sites in `importers` when present.

The number in front of each caller is the shortest distance to the selection in links, including unsure links unless you pass `--no-unsure`. A `?` means every path uses an unsure link. A sure path can be longer than the distance shown. The terminal lists up to 30 callers and 30 direct import sites. The counts cover the complete result.

Use a function name (`priceOf`, `Store.save` or `save`), a node id (`"src/cart.js#total"`), an entry point label (`"GET /items"`) or a project-relative file path. If several matches lead to different targets, the command lists their ids, files and lines and exits with code 2. Repeat the query with one of those ids. The sample project accepts both of these commands.

```
codegraph blast total test/fixtures/shop
codegraph blast "src/cart.js#total" test/fixtures/shop
```

An exact node or entry point id wins. Code Graph then checks names and labels together, then file paths, then case-insensitive names and substrings. A path selects the nodes in the file unless an exact name or entry point label already matched. A search for `outer.deep` includes `outer.deep~2` and other declarations with that source name. The full id `src/lib.js#outer.deep~2` selects one. If nothing matches the tool suggests similar names when available.

Matches for the same nodes count once. The entry point of an exported class includes its methods and takes precedence over the class alone. When several affected routes have the same label the report includes the file, line and id of each.

- `--no-unsure` follows sure links only.
- `--json` prints the whole report as JSON.

Every `blast` run indexes the project again, which takes seconds on a large one. The query itself takes milliseconds. A saved graph from `index --out` can serve as the earlier state of `diff`.

Exit codes:

- `0`: the report is printed.
- `1`: an error: the folder does not exist or holds no JavaScript or TypeScript files, the arguments are wrong, or `codegraph.config.json` cannot be read or names an entry point that is not there.
- `2`: the query matches nothing, or several functions or entry points.

`index` and `serve` also use `0` for success and `1` for errors, including a failed write to `--out` or a server that could not start.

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
Time, ms                 474

Unresolved method calls
  server.js:4
  server.js:5
  server.js:6
  src/cart.js:3
  src/items.js:4
  src/items.js:8
  src/legacy.js:5
  src/legacy.js:9
```

The rows from "Dynamic calls" to "Skipped files" count what the tool could not follow; "What it does not see" below says what they mean. Their units differ: calls in the code for "Dynamic calls", "Unresolved method calls" and "References to non-nodes" (each call counts, also several on one line), a file and a module path it imports for "Unresolved imports", files for "Skipped files". "Unresolved method calls" counts every method call on a value of unknown type that gave no link, also the calls that could only go into a package or a built-in object (`res.send()`), so it is large in most projects and is not the number of missing links.

The terminal shows up to 20 locations per group. In JSON, `stats.callSites` groups line numbers by file for dynamic calls, unresolved method calls and references to non-nodes. `stats.syntaxErrors` gives the file, line, column, TypeScript error code and message. These fields are omitted when empty. Each item in `stats.unresolvedImports` gives the first line where that file imports the missing path. `skipped` lists skipped files and reasons. A consumer such as `head` can close the output pipe early.

- `--json` prints the whole graph as JSON instead.
- `--out file` also writes the graph as JSON to that file, relative to the current folder:

```
codegraph index test/fixtures/shop --out shop-graph.json
```

The JSON of the graph holds the absolute path of the project folder (`root`), the paths of all files, the names and signatures of all functions, the first sentence of the comment above each and hashes of their text. The hash of a function covers its own text: the functions written inside it, blank lines and a trailing comma are not part of it. File hashes treat CRLF and LF as equivalent in text files without zero bytes. The report of `blast --json` holds the same for the functions in it, without the folder path. Look at such a file before you share it.

### diff

`codegraph diff [dir] [--base <revision | snapshot | file.json>] [--all] [--json] [--ignore <glob>]` compares the project on disk with an earlier graph. It also checks the current files for import cycles, calls or imports across forbidden layers, functions and classes with no callers found, new files with no imports into them, and missing project imports.

```
codegraph diff
codegraph diff --base HEAD~1 --all
codegraph diff test/fixtures/shop --base shop-graph.json --json
```

By default, changes in the project folder are compared with `HEAD`. On a clean branch the tool looks for the point where it left the main branch, then tries the first parent of `HEAD`. With just one clean commit the checks run without a comparison. Before the first commit, outside Git or when Git is unavailable, the newest snapshot is the default. If that snapshot cannot be used, Code Graph explains why and runs the checks without it. Choose an older snapshot with `--base`. With no usable base the report shows the checks of the current state alone.

`--base` looks for an existing `.json` file relative to the working directory, then a Git revision, then a snapshot name. Use `snapshot:before` to choose a snapshot called `before` even if a branch has that name. Saved graphs must match the tool and TypeScript versions, schema, ignore masks and detectors. The same `--ignore` masks apply to both sides of a Git comparison. The default detectors now include `next`. For a graph saved before this change, create a new snapshot with this version or compare against a Git commit.

An abridged example from a project with layer rules follows.

```
Since HEAD (a1b2c3d "Add paging"), uncommitted changes
Added 3 · Changed 5 · Calls changed 1 · Moved 2 · Removed 1      Files: 2 added, 4 changed
Affected: 4 entry points and 17 functions (6 tests)

Findings (3 new)
  ! Import cycle       src/services/user.ts → src/db/users.ts → src/services/user.ts
                       new import: src/db/users.ts:3
  ! Layer rule broken  ui → db   src/ui/UserList.tsx:4 imports src/db/users.ts
  ∅ No callers found   formatDate   src/lib/date.ts:12
Added
  + formatDate         src/lib/date.ts:12
Changed
  ~ UserService.list   src/services/user.ts:20
Removed
  − legacyList         src/services/user.ts (was line 40)
Already there before: 1 import cycle, 12 functions without callers (--all lists them)
Layer rules: 3 layers from codegraph.config.json
```

`Calls changed` means a node kept its own text but its sure outgoing calls or references changed. `Affected` combines added, changed and rewired nodes in one blast radius. A caller reached from two targets counts once. As in `blast`, the counts include top-level code. `tests` counts nodes in test files separately from `functions`. A file that stopped or started being read gets a file status instead of a list of removed or added functions. Links to and from that file are left out of the comparison too.

If the parser reports a syntax error, you can still explore the code it recovered. The comparison warns about the error and leaves that file's nodes and their links out of both sides of the change list. Fix the syntax and refresh before drawing conclusions about missing calls.

The terminal shows at most 20 rows per section. `--all` expands those sections, lists earlier findings and gives the reason for each uncertain no-callers finding. `--json` prints the complete change report. Exit code `0` means a report was produced, even with findings or without a base. Code `1` signals an error such as invalid layer rules. Code `2` means the requested base was missing or incompatible.

### snapshot

`codegraph snapshot [dir] [--name <name>] [--ignore <glob>]` saves a compressed graph in the local user data folder and prints its location. The graph holds paths, signatures, comment summaries and hashes as described under `index`. It contains no source file bodies. The newest 20 snapshots per project are kept.

```
codegraph snapshot test/fixtures/shop --name before
codegraph snapshot test/fixtures/shop --list
codegraph diff test/fixtures/shop --base snapshot:before
codegraph snapshot test/fixtures/shop --delete before
codegraph snapshot test/fixtures/shop --delete-all
```

Omit `--name` for a local timestamp. Names may have up to 40 ASCII letters, digits, dots, dashes or underscores. `--list` shows names, times and the folder. `--delete <name>` removes one snapshot, and `--delete-all` removes all snapshots of that project. These operations are mutually exclusive. Exit code `0` means success, `1` signals an error including an invalid or taken name, and `2` means the name given to `--delete` was missing.

### Ignore masks

Use `--ignore <glob>` when indexing, serving, querying, comparing or saving a snapshot. The mask matches project-relative paths and accepts either slash direction. Both `src/legacy/**` and `src\legacy\**` work. Repeat the flag to add masks and quote each one. A warning identifies masks that matched no paths during the scan. A parent folder or an earlier exclusion may already have removed the files.

```
codegraph index test/fixtures/shop --ignore "test/**"
```

## The screen

The header and browser tab show the project folder name. On a narrow screen, controls wrap onto extra rows. Long frame titles keep the file name or shorten its middle. Hover over a title for the full path.

- **Click** a function, a file, a folder or an entry point: everything outside its blast radius goes into shadow, and the strip under the header shows the summary (`Affected: 3 entry points and 4 functions`, `In test files: 1`, `Uses: 2 functions`). Click an empty place to clear it.
- In the overview, **double click a file or a folder** to open or close it. When a project has more than 40 files, the first view shows folders.
- **Double click a function** to open the code panel and see its source, direct neighbours, external calls and an **Open in VS Code** link. Click a neighbour to select it. A function that passes another one as a value appears among its callers. A `?` means all links between the two are unsure. The panel lists data readers, data sources and direct import sites separately. If the file changed after indexing the panel offers **Refresh**.
- Press **/** or **Ctrl+K** to search for a function, file or route. You can also paste a node or entry point id or a location such as `server.js:4`. Search shows the total and loads another 40 results as you scroll or navigate with the arrow keys, Page Up or Page Down. Press Enter to select a hit. A function or an entry point opens its beam. Files and entry points with more than 40 nodes open in the overview. Picking the same result again brings it back into view.
- **Esc** dismisses the open search results or health list. With those closed it closes the code panel, then clears the selection on the next press.
- **Show full beam** draws the selection, what leads to it and what it uses. The button is disabled when that beam is already open or the selection has more than 40 nodes. Click **N more above** or **N more below** to show the next 40 nodes on that side. The same buttons stay within reach above the graph. **Overview** takes you back.
- **Compact view** opens automatically when the first page has more than 12 nodes and at least 24 unsure links between them. It starts with the targets and their nearest neighbours, normally 12 nodes in all. It keeps sure links between visible nodes and a shortest visible path in each direction, hiding extra dashed links. Turn it off to restore the usual first page and all its links. You can also turn it on manually for a full page of 40 nodes with up to 12 targets. The summary always covers the full result.
- **Sure links only** computes the shadow and the summary from sure links alone. In the full beam the unsure links, and what is reached only through them, leave the canvas as well. In the overview they stay drawn: a dashed link between two nodes that are still lit is then not part of the result, and the number on a link between files still counts its unsure links.
- **Hide tests** takes test files off the canvas and out of the search.
- **Collapse all** closes the files and folders you opened and the extra nodes of a beam.
- **Refresh** indexes the project again and keeps what you opened.

The marks:

- A solid link represents a call or reference the tool could resolve, a module load or a data read. A **dashed link** marks a possible target. The tool matched the method by name alone or found a possible implementation in a class that extends or implements the declared type, or in an object literal typed for it or a derived interface. A link between two files or folders is dashed only when every link it stands for is unsure.
- A **number on a link** is how many links of the graph it stands for: a link between two files or folders joins all the links between their functions.
- The **number of functions on a file** counts its functions, methods and classes, not its top-level code; the summary counts the top-level code of a file as well.
- The **warning sign** on a function means it makes dynamic calls (`obj[name]()`, `eval`, `require(variable)`), whose target cannot be determined; hold the pointer on it to see how many. Method calls that gave no link for want of a type do not set it.
- `▶` marks an entry point, and on a file, how many entry points it holds.
- The **health badge** counts syntax errors, unresolved project imports, references to non-nodes, skipped files, unmatched ignore masks and excluded browser profiles. Click it for details, including paths, reasons and available line numbers. Click a source location to open it in VS Code. The list also includes dynamic calls and unresolved methods. These two categories do not affect the badge count. A `✓` can still appear when calls went unresolved.

### What changed

After the first picture appears, Code Graph makes the same comparison as `codegraph diff`. **Changes 12** might mean seven added, changed, moved or removed nodes and five new findings. Changes to calls count as node changes too. A node counts once even when both its text and its calls changed. File and entry point counts are separate. Without an earlier state the button reads **Findings** and counts all findings in the current graph.

- **Choose an earlier state** next to the button. This changes the comparison and its marks. **Overview** continues to show the current project. Open **Changes** to inspect the difference. The screen keeps your choice across **Refresh**, even if `HEAD` moves. Pick **Default** to let the tool decide again. After the first refresh you can also compare with the graph from the start of this server session.
- **Save snapshot** saves the graph the server has now and adds it to the list. If you edited files since the last indexing, press **Refresh** first.
- Press **Changes** to see the combined blast radius and a view of the added and changed nodes, including those whose calls changed. The view starts with 40 nodes, giving priority to findings. **N more changes** adds the next 40. A last node left on its own joins the preceding group. Pick a function to see its own radius. **Overview** takes you back to the files with the marks still on them.
- A green `+` marks an addition. A yellow `~` marks a change to the text (filled badge) or to calls alone (outline). A `→` marks a move and a `−` in the list marks a removal. A dashed border and `∅` mark a function for which the check found no caller or only uncertain evidence of use. A pink `!` marks an import cycle, a broken layer rule or a missing import. Green links in **Changes** are new. Pink links in **Overview** point out imports in a cycle.
- The list groups findings, changes to functions and changes to entry points. Expand **Possibly unused** for less certain findings and **Already there before** for findings shared by both states. Click a cycle to bring its files into view, or a removed function to see where it was and who called it.
- Double click a function whose text changed to open **What changed**. The panel lists calls it gained or lost. With a Git commit it compares the lines of code when both versions are available and each has at most 1,500 lines. With a snapshot or the start of the session it uses the earlier signature, description and line numbers instead. Only Git can show the earlier code of a removed function.

## What it does not see

The graph comes from reading the source, not from running it. To trust the numbers, know where the reading stops.

- **A call the tool cannot follow gives no link, and a link it has only a name for is drawn dashed.** Where it knows what it left out, it says so: the `Not counted` line of the summary counts the places where a call by name was dropped although one of the functions it could go to is the selection or leads to it, and the health badge counts the imports it did not find and the references it could not link. `Not counted` counts places in the code (a function and a line) for each method name, not calls and not missing callers: two calls of the same name on one line count once, calls of two names on one line count twice, and the place may lie in a function that is already counted as affected.
- **Calls by name on a value without a type** (`x.save()` where nothing tells what `x` is): when one to five functions of the project have that name as a method or a property, each gets a dashed (unsure) link. A name like a built-in method (`get`, `find`, `push`) or more than five candidates give no link; the call is counted under "Unresolved method calls", and in `Not counted` when it could reach the selection. A call whose name no function of the project has (`res.send()`) gives no link either, and it is counted under "Unresolved method calls" as well.
- **Calls through an interface or object type** can reach a method in `const a: I = { m() {} }` or `const a = { m() {} } satisfies I`. The method needs its own node and the object needs a type at the point where it is written. An object that only matches the shape of `I` gets no link through `I`. The tool can also list implementations used only in tests and ones written for other type arguments.
- **Dynamic calls** (`obj[name]()`, `require(variable)`, `import(variable)`, `eval`, `new Function`) give no link. The function that makes them carries the warning sign.
- **A function that reaches the call as a value** gives no link: one returned by a hook or a factory (`const t = useLabels(); t()`), a closure, a value from React context, a variable that gets its function in a later assignment or by a condition (`const f = a ?? b; f()`). The health badge counts such calls under "References to non-nodes"; a value read with React's own `useContext` is not counted. The wrappers described under "Where a sure link says more than the code does" are the exception.
- **CommonJS** (`require`, `exports`, `module.exports`) is followed in `.js` and in `.ts` files, with these exceptions: an object made with `new` from a required class (its methods are matched by name), the value a call returned (`require("./db").open().get()`), `Object.assign(module.exports, …)`, chained assignments (`exports.a = exports.b = fn`, `module.exports = exports = fn`), exports under a computed key (`exports[name] = fn`), and names taken apart from a variable that holds a required module (`const m = require("./x"); const { a } = m`).
- **Methods of an unnamed class** (`new class { … }`) and of an object returned by a function that is not itself in the graph, such as one called on the spot (`(() => ({ run() {} }))()`), are not functions of the graph: a call to one gives no link. The health badge counts such calls under "References to non-nodes". The methods of an object returned by a named function are in the graph.
- **Named callbacks** passed to calls or constructors and those in object properties or arrays can have their own nodes. A handler written as `function listUsers() {}` on a route is searchable both as `listUsers` and by its route name. A name such as `factory` in `module.exports = function factory() {}` is also preserved. JSON uses `declaredName` when the declaration and binding names differ. An anonymous callback without a node contributes its calls to the enclosing node.
- **Data dependencies** use the defining module as the target. Changing one constant in a file can therefore flag readers of other constants in the same file. Code Graph follows resolvable reads through imports, re-exports and common `require` forms. It cannot trace every value through assignments, complex expressions or runtime keys.
- **The `exported` field** of a function in the JSON graph and the entry points of the kind `export` use ES exports and the CommonJS exports of `.js` files. CommonJS exports written in a `.ts` file do not count there.
- **Only the root config file and the files it `extends`** are read: path aliases defined only in a config file that the root one points to with `references`, or in a subfolder, give no link. An import through such an alias is reported as not found when the alias starts with `@/`, `~/` or `#`; an alias of another shape (`@lib/util`) looks like the name of a package: the call is listed among the calls into packages, and nothing counts it as a warning. A `paths` alias that resolves to a file outside the project folder can have neither a graph link nor a missing-import warning.
- **Express-style routes** are recognized by the shape of the call. Outside tests, `x.get("/path", handler)` qualifies when the path is a literal starting with `/` and at least one handler is a project function. This also applies to `post`, `put`, `patch`, `delete`, `options`, `head` and `all`. The detector follows static prefixes on mounted routers, including chains such as `Router().use("/api", router)`. Runtime paths and handlers supplied entirely by packages can be missed. A mock with the same shape, or `map.get("/key", fallback)` with a function as fallback, can count as a route.
- **Script entry points** include files named in `bin`, files run by `node`, `tsx` or `ts-node` in package scripts, and files with a Node shebang. A file that runs code when loaded also qualifies if no other non-test file imports it at runtime. A file under `bin/` or `scripts/` qualifies if no other non-test file imports it at all. Test files and tool configuration or setup files are excluded. Imports from tests stay in the graph. `import type` and `export type` disappear at build time. A declaration with every name marked `type` counts as type-only unless `verbatimModuleSyntax` is on. An interface imported without that mark counts as a value import.
- **Next.js** detection uses a Next dependency, a Next config file or a recognizable HTTP handler export in an App Router file. It looks for named HTTP handlers in `app/**/route.*`, default page exports in `app/**/page.*` and `pages/`, and default API handlers under `pages/api/` (labelled `ALL`). It also checks the `src/` forms, keeps dynamic segments and omits route groups. Files under these framework folders or `components/` are excluded from automatic script detection unless explicitly launched. Custom extensions, rewrites and decorator-based frameworks such as NestJS need manual entries in `codegraph.config.json`.
- **Package entry points** use literal paths in `main`, `module`, and `exports`. A package without those fields can expose `index.js`. Code Graph reads the root manifest and workspace packages matched by npm or Yarn `workspaces`, or by a simple top-level `packages` list in `pnpm-workspace.yaml`. Exclusion patterns beginning with `!` are supported. Without a workspace list it checks `packages/*`. Complex YAML and wildcard export targets are outside these rules. Discovering a package entry point and resolving a call across packages are separate steps.
- **A monorepo loses the links between its packages when an import by package name does not lead to their source.** Packages of one repository that import each other by package name (`import { add } from "@acme/math"`) are joined by the package manager through `node_modules`. The tool follows such an import when it ends at a source file of the project: the dependencies are installed, and the `package.json` of the imported package (`exports`, `types`, `main`) points at its sources, directly or under a condition named in `customConditions` of the root `tsconfig.json`. In the other cases, without `node_modules` or with a `package.json` that points at a build (the folder `dist` is never read), the import looks like an import of any outside package: a call through it gives no link and is listed among the calls into packages, and nothing counts it as a warning. Then map the names with `paths` in the root `tsconfig.json`.
- **The picture has limits.** The usual first page has a budget of 40 nodes, or 12 in compact view. In the overview the rest stays in closed folders; in an expanded file and in a beam it is folded into "more" nodes. Some things come on top of the 40. The top level of a project is always drawn whole: a project with more than 40 files and folders directly in its folder draws all of them. A folder you open draws all its files, every file you expand draws up to 40 of its functions on top (41 when only one more would be left), and a click on a "more" node of a beam adds the next 40 nodes. The frames of the files and the entry points are drawn as well, however many there are. In a benchmark of the original view on two open source projects of 662 and 840 files, the full beam of 40 functions was about 5 200 and 5 500 px wide: two and a half windows 1280 px wide at the zoom it opens at. The map in the corner moves the view. A dense folder or a big file opened by hand is not a readable picture: such folders were 7 000 to 21 000 px wide, and the layout of the largest such views, timed apart from the page, took 1 to 4.5 seconds. The way to a function there is the search and the beam.

### Where a sure link says more than the code does

For a call, a sure link means the tool resolved its target from the source. The target may never run. The following cases can also give an extra link or miss the actual target.

- **A CommonJS export assigned more than once** (`exports.pick = function () { … }` and, under a condition, `exports.pick = function () { … }` again): a call of `pick` from another file gets a sure link to each of the two functions, and "Sure links only" keeps both. An assignment inside a function counts even when nothing calls that function. In a `.js` file one mix still loses a caller: with `module.exports = impl` in one place and `module.exports = require("./other")` in another, a call of the exported value gets a link only to what `./other` exports, and `impl` gets none.
- **A function passed to a wrapper and bound to a name** (`const Fast = memo(Component)`, `const save = asyncHandler(saveUser)`, `export default connect(mapState)(Page)`): a use of the name gets a sure link to every function of the project among the arguments. That fits wrappers that call what they are given. The tool does not read what the wrapper does with its arguments: `const run = keepFirst(a, b)` links a call of `run` to `a` and to `b`, and a factory that never calls its argument still gives a link to it. The rule holds where the name is a variable at the top level of a file, an export or a class field; the same line inside a function gives no link and is counted under "References to non-nodes".
- **A variable that holds a function and is assigned again** (`let run = () => 1; if (fast) run = () => 2`): a call of `run` gets a sure link to the first function only.
- **A wrapper of the project used on a route** (`app.get("/a", wrapAsync(handler))`) is counted among the handlers of every route that uses it, so its blast radius holds all those routes.
- **A file loaded inside a function** (`const load = () => import("./reports.js")`, or `require("./reports.js")` in the body of a function): the function gets a sure link to what `reports.js` runs when it is loaded. The link says which file is loaded; it does not say that the function runs or reaches that line.

### Limits of the comparison

- A Git comparison uses the same files on disk for paths Git ignores, including `node_modules`. A snapshot records the graph as it was when you saved it. Installing or removing dependencies between a snapshot and a comparison can therefore change the links even if you left the source alone.
- The tool can match a file moved whole or a function whose text has a unique match. The declaration name is part of a function's text, so a rename alone can appear as a removal and an addition. Repeated names can be ambiguous when both the text and the order change.
- **No callers found** describes what the tool could follow in this project. Another project, a framework or a dynamic call may still use the function. The check skips methods and object members. Calls inside an anonymous callback without a node are attributed to its enclosing node.
- **Calls changed** considers only sure calls and references. A change to an unsure link alone does not put the function in that group.
- A syntax error can leave the graph incomplete. Code Graph reports syntax errors found by the TypeScript parser and leaves affected declarations out of the comparison. Type checking, build errors and runtime behaviour remain outside that check.

## Privacy

- The server listens on 127.0.0.1 only and refuses a request whose `Host` or `Origin` header names anything but `127.0.0.1` or `localhost`.
- The tool makes no network requests, and the page loads nothing from the internet.
- Indexing leaves the project and its Git index alone. Code Graph uses read-only Git commands and never fetches. It reads earlier function code from Git on demand for the open panel and saves no copy on disk.
- `index --out` writes the graph to the file you name. A snapshot stores a compressed graph with the project path, file paths, names, line numbers, signatures, first sentences of comments, hashes and links. It omits function bodies. Check these details before sharing either kind of file.
- Snapshots live under `snapshots/<project>-<path hash>` in the data folder. Set `CODEGRAPH_HOME` to choose that folder. The defaults are `%LOCALAPPDATA%\codegraph` on Windows, `~/Library/Application Support/codegraph` on macOS and `$XDG_DATA_HOME/codegraph` on Linux (`~/.local/share/codegraph` when unset).
- Run `codegraph snapshot [dir] --list` to see the exact folder. Use `--delete <name>` for one snapshot or `--delete-all` for all snapshots of that project.

## Configuration

An optional file `codegraph.config.json` in the project folder:

```json
{
  "ignore": ["src/legacy/**"],
  "testFiles": ["**/*.test.*", "e2e/**"],
  "entryPoints": [
    { "file": "src/worker.js", "function": "start", "label": "worker" }
  ],
  "layers": [
    { "name": "ui", "files": ["src/ui/**", "src/pages/**"], "mayUse": ["services"] },
    { "name": "services", "files": ["src/services/**"], "mayUse": ["db"] },
    { "name": "db", "files": ["src/db/**"], "packages": ["pg", "knex", "@prisma/*"] }
  ]
}
```

- `ignore`: masks of files and folders to leave out, added to those of `--ignore`. Masks are matched against paths from the project folder.
- `testFiles`: masks of test files. They replace the default masks, which match files named `*.test.*` and `*.spec.*` and everything in folders named `__tests__`, `test` or `tests` at any depth. Test files are marked, can be hidden, give no route or script entry points, and are counted apart in the summary.
- `entryPoints`: entry points of your own, of the kind `custom`. `file` is a path from the project folder; `function` is the name of a function in that file as the graph names it (`start`, `Worker.run`), and without it the entry point is the top-level code of the file; `label` is the name shown, the file path by default. Two entries may name the same function under two labels; each is an entry point of its own. An entry point that names no file or function of the graph stops the indexing with an error.

The first matching `files` or `packages` mask assigns a file or package to a layer, which may use itself and the layers listed in `mayUse`.
Permissions do not pass along a chain, so here `ui` may use `services` but cannot use `db` or import `pg` directly.
A file in no layer may use anything, and any file may use it.
Code Graph rejects unknown top-level options, invalid masks and malformed entries in `entryPoints` during indexing. `ignore` and `testFiles` must be arrays of non-empty strings. The optional `$schema` key is accepted. Layer validation runs during comparison and names the invalid layer or field.

What is always left out:

- the folders `node_modules`, `.git`, `dist`, `build`, `out`, `coverage` and every folder whose name starts with a dot;
- what the `.gitignore` in the project folder lists;
- folders reached through a symbolic link or a junction, and files reached through a symbolic link;
- declaration files (`.d.ts`, `.d.cts`, `.d.mts`).

The scanner also skips nested Chromium browser profiles identified by a known user data path or paired markers such as `Preferences` and `Extensions/`. The warning names the folder. JSON lists these folders in `stats.profileFolders` and unmatched masks in `stats.unmatchedIgnore`.

The `skipped` list covers `*.min.js`, `.astro`, `.vue` and `.svelte` files, source files over 512 KiB and files the scanner listed but could not read. Code Graph reports unsupported templates because they may contain calls missing from the graph. Other unsupported extensions are ignored.

The tool reads `tsconfig.json`, or else `jsconfig.json`, in the project folder, together with the files it `extends`. Their path aliases and compiler settings are used. What they leave unset gets the tool's own settings: the latest language version, and modules resolved the way a bundler does it. A root config file it cannot read or parse is ignored. Other config files are not read: neither the ones the root file points to with `references` nor the ones in subfolders. Path aliases defined only there give no link ("What it does not see" says which of them are reported).

## Platforms

Developed on Windows 11 with Node 24. GitHub Actions checks every push to `main` and every pull request on Windows, macOS and Linux: the unit tests with Node 24 on all three and with Node 22 and 26 on Linux, the packed and installed tool with Node 20 on all three, the browser tests on Linux and Windows. The lowest releases this README names, 20.19.0 for the tool and 22.12.0 for the unit tests, are checked on Linux.

## Development

- `npm run typecheck`: the TypeScript check of the tool and of the web app.
- `npm test`: the unit tests (Vitest). They need Node 22 (22.12 or newer), 24, or 26 and newer. On Node 20 `npm install` warns about the engine of Vitest: the unit tests do not run there, the build and the tool do.
- `npm run e2e`: builds the tool and runs the browser tests (Playwright). It downloads nothing: install Playwright's Chromium once with `npx playwright install chromium` (on Linux `npx playwright install --with-deps chromium`, which also installs the system libraries the browser needs).
- `node scripts/check-package.mjs`: packs the tool, installs the archive into a new folder outside the repository, runs `codegraph index`, `diff`, `snapshot` and `serve` from there and removes what it made. The last line is `package check: ok` or names the step that failed. On Windows its last step starts the package's `bin` file with Node, because stopping a `.cmd` shim would leave the server running. `npm install` in that folder takes the three dependencies from npm's cache, or from the registry if they are not there.

## License

MIT, see [LICENSE](LICENSE).
