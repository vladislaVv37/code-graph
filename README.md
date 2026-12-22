# Code Graph

[![CI](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml/badge.svg)](https://github.com/vladislaVv37/code-graph/actions/workflows/ci.yml)

Code Graph is a local tool that builds a function-level call graph of a JavaScript or TypeScript project and shows, for a function you pick, what leads to it and what it uses: the functions that call it or pass it on as a value, directly or through other functions, the entry points (routes, scripts, exports) those paths start from, and the functions it calls. It reads the source and runs nothing, so it follows only what the source shows: [What it does not see](#what-it-does-not-see) lists the calls it misses. You see the result in the terminal or as a graph in the browser.

Start at a route, a script or a function with [`codegraph trail`](#trail). Follow the steps to a database call, a file write, a network request or the response to the client. Use `codegraph diff` to see which functions changed since a commit or a saved snapshot, what they affect and which checks found something new.

An [MCP server](#use-it-from-an-ai-agent) gives a coding agent the same graph. Ask who depends on a function before editing it, then check what changed. With activity logging enabled, open **Agent** in the browser to inspect the nodes each response included.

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

The examples below use the small sample project `test/fixtures/shop` from the repository folder. Put your project folder in its place. Commands default to the current folder, with one exception for [MCP](#use-it-from-an-ai-agent). Without `npm link`, write `node dist/cli/main.js` where the examples say `codegraph`.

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

### trail

`codegraph trail <query> [dir] [--to <query>] [--depth n] [--all] [--no-unsure] [--json] [--ignore <glob>]`

```
codegraph trail "GET /items" test/fixtures/shop
codegraph trail "GET /items" test/fixtures/shop --all
codegraph trail "GET /items" test/fixtures/shop --to priceOf
codegraph trail priceOf test/fixtures/shop --depth 2 --json
```

The first command starts at the handler for `GET /items`. Its response is the only outside effect in this example.

```
Trail from GET /items  server.js:4
Static order: calls are listed as they appear in the code. Conditions are not evaluated.
5 steps · 1 on the way to results · 1 result

1  listItems  src/items.js:3  listItems(req, res)
     ▸ response  res.json (express)  src/items.js:4
+ 4 calls off the main trail (--all shows them)

Results
  response  res.json (express)  src/items.js:4  1
```

The second command also shows `priceOf` and the other three steps. The third asks how this route reaches `priceOf`. Queries use the same names, labels, ids, file paths and ambiguity rules as `blast`. When the query matches a file path, the nodes in that file are separate starting points. An exact entry point label takes precedence over a path.

- A trail visits the handlers of an entry point in order and follows each branch in depth-first order. Outgoing links are sorted by their first source line. On the same line, calls come first, then references (`passes on`), then module loads (`loads`). Ties within each kind use sure links first, then the target id. Multiple sites of the same link make one step. A repeat points to the step where that node was expanded, including in a cycle.
- By default the text shows the steps leading to primary results. If there are none, file reads and console output can supply the results instead. With no results, all visited steps appear. The counts include folded branches. Use `--all` to see their steps and results.
- Results are grouped by the step that makes the outside call. A handler's response can appear alongside the handler even when it follows a call to another function. Each result gives its first source location and the chain of step numbers leading to it.
- The default depth is 12, starting at 0. `--depth n` changes it. At most 400 steps are visited. A node reached at the depth limit can still be expanded if a shorter branch reaches it later. A limit warning and `truncated` in JSON indicate an incomplete traversal.
- `--to` finds one path. It prefers the shortest path made entirely of sure links. If none exists it tries the shortest path allowing unsure links and marks each unsure hop. `--no-unsure` excludes those links in both modes. A path can include `reads data` to explain a blast dependency. A trail skips those links because reading a value does not rerun the module. Path search stops at 100,000 visited nodes per pass and reports when the search was cut short. `--all` and `--depth` apply only to a trail.
- Test files are skipped unless the trail starts in a test or a path has a test endpoint. The order of asynchronous work, which conditional branches run and which values flow through arguments are unknown.
- `--json` gives `trail` or `path`, each visited node once in `nodes`, a `note` about static order and any indexing warnings. A trail includes the full set of visited steps, results and repeats, plus the selected `entryPoint` when available. Each description uses the first sentence of the comment or the signature, limited to 200 characters. Top-level code is labelled with its file.
- Exit code `0` means a trail or path was produced. Code `1` signals an indexing or argument error. Code `2` means a query was missing from the graph, ambiguous, or no path was found. Check `path.truncated` to distinguish an unfinished search.

Like `blast`, each CLI invocation indexes the folder once. In the browser, switching views uses the graph already in memory.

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
Unresolved method calls  6
Unresolved imports       0
References to non-nodes  0
Skipped files            0
Time, ms                 474

Unresolved method calls
  server.js:4
  server.js:5
  server.js:6
  src/cart.js:3
  src/legacy.js:5
  src/legacy.js:9
```

The rows from "Dynamic calls" to "Skipped files" count what the tool could not follow. Dynamic calls, unresolved methods and references to non-nodes count individual calls, including several on one line. Unresolved imports count a file and a module path it imports. Skipped files count files. An unresolved method call has no known receiver type and gave no link by name. It can still be a library call. Here Code Graph recognizes `res.json` and `res.end` as Express responses, leaving six unresolved calls.

The terminal shows up to 20 locations per group. In JSON, `stats.callSites` groups line numbers by file for dynamic calls, unresolved method calls and references to non-nodes. `stats.syntaxErrors` gives the file, line, column, TypeScript error code and message. These fields are omitted when empty. Each item in `stats.unresolvedImports` gives the first line where that file imports the missing path. `skipped` lists skipped files and reasons. A consumer such as `head` can close the output pipe early.

- `--json` prints the whole graph as JSON instead.
- `--out file` also writes the graph as JSON to that file, relative to the current folder:

```
codegraph index test/fixtures/shop --out shop-graph.json
```

The JSON of the graph holds the absolute path of the project folder (`root`), the paths of all files, the names and signatures of all functions, the first sentence of the comment above each and hashes of their text. Function hashes exclude nested functions, blank lines and a trailing comma. File hashes treat CRLF and LF as equivalent in text files without zero bytes. Both `blast --json` and `trail --json` include details of the nodes in the report, including relative paths, comments and external calls. Review these reports before sharing them.

### diff

`codegraph diff [dir] [--base <revision | snapshot | file.json>] [--all] [--json] [--ignore <glob>]` compares the project on disk with an earlier graph. It also checks the current files for import cycles, calls or imports across forbidden layers, functions and classes with no callers found, new files with no imports into them, and missing project imports.

```
codegraph diff
codegraph diff --base HEAD~1 --all
codegraph diff test/fixtures/shop --base shop-graph.json --json
```

By default, changes in the project folder are compared with `HEAD`. On a clean branch the tool looks for the point where it left the main branch, then tries the first parent of `HEAD`. With just one clean commit the checks run without a comparison. Before the first commit, outside Git or when Git is unavailable, the newest snapshot is the default. If that snapshot cannot be used, Code Graph explains why and runs the checks without it. Choose an older snapshot with `--base`. With no usable base the report shows the checks of the current state alone.

`--base` looks for an existing `.json` file relative to the working directory, then a Git revision, then a snapshot name. Use `snapshot:before` to choose a snapshot called `before` even if a branch has that name. Saved graphs must match the tool and TypeScript versions, schema, ignore masks and detectors. The same `--ignore` masks apply to both sides of a Git comparison. The default detectors include `next`.

The graph and change report use schema version 4. Each file now records its size in bytes on disk. To compare with a snapshot or JSON graph from an earlier schema, recreate that base with the current tool or choose a Git revision. Changing `effects` or `trailIgnore` alone does not invalidate a comparison.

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

## Use it from an AI agent

Build Code Graph once. The client starts `codegraph mcp [dir] [--ignore <glob>] [--activity]` as a local process over standard input and output. It supports MCP 2026-07-28 and earlier clients that send `initialize`, including 2025-11-25 and 2025-06-18. You can use it with the browser closed.

### Connect a client

In Claude Code, run this command from your project. Replace the example path with the absolute path to the built CLI. With no project argument, the server uses `CLAUDE_PROJECT_DIR` if set, then its working directory.

```sh
claude mcp add codegraph -- node "/absolute/path/to/code-graph/dist/cli/main.js" mcp
```

To share a configuration with a Claude Code project, put a `.mcp.json` file like this at the project root. Use a path that works on each machine. If `claude mcp get codegraph` shows `Pending approval`, open Claude Code in that project and review the server command before accepting it.

```json
{
  "mcpServers": {
    "codegraph": {
      "command": "node",
      "args": ["/absolute/path/to/code-graph/dist/cli/main.js", "mcp"]
    }
  }
}
```

For Codex CLI, give the server a distinct name and pass the project folder explicitly. Use a different name if you already have that registration.

```sh
codex mcp add codegraph-local -- node "/absolute/path/to/code-graph/dist/cli/main.js" mcp "/absolute/path/to/project"
```

For other stdio clients use `node` as the command. Pass the absolute CLI path, `mcp`, the project folder and any flags as separate arguments. On Windows, forward slashes work in JSON paths such as `C:/work/code-graph/dist/cli/main.js`. Restart the server after rebuilding the tool or changing its launch settings.

### Ask about the graph

Try the sample project with the prompt “Find `priceOf`, show its callers, then trace how `GET /items` reaches it.” All six tools are read-only.

| Tool | Example arguments | Result |
| --- | --- | --- |
| `overview` | `{}` | File, function, link and entry point counts, gaps in analysis, folders and entry points |
| `find` | `{"query":"total","limit":10}` | Matching nodes, files and entry points. Use `mode: "text"` for literal source matches. |
| `blast_radius` | `{"target":["priceOf","src/cart.js#total"]}` | One combined radius with callers, entry points and tests. A single string works too. |
| `function` | `{"id":"src/price.js#priceOf","fields":["code","callers"]}` | The requested parts of a node. Pass `file` instead of `id` to read a range across functions. |
| `trail` | `{"from":"GET /items","to":"priceOf"}` | One path between two targets. Omit `to` for steps and effects in static order, with optional `all` and `depth`. |
| `changes` | `{"base":"session"}` | Changes, affected counts and findings, with new findings first |

For a cross-file chain, start with `trail` and both endpoints. It prefers a shortest path made of sure links. To check alternative branches, ask `function` for `["calls","code"]` at the decision point. Inspect the link kinds and conditions in the source. Set `include_unsure` to `false` in `blast_radius` or `trail` to follow only sure links. The same [static analysis limits](#what-it-does-not-see) apply to every client.

If `blast_radius` detects no entry points, the first page includes a `hint`. With only sure links enabled, try including possible links. If you still expect a caller, use `find` in text mode to check interface calls and callbacks. A matching line alone cannot establish a call.

`changes` follows the [diff](#diff) rules for Git and snapshots. Outside Git with no snapshots it compares against the first graph this process built. Ask explicitly for `session`, a Git revision such as `HEAD~1`, or `snapshot:before`. A revision can also fall back to a snapshot name. When a comparison is unavailable, the tool reports an error and suggests bases. The MCP tools do not load arbitrary graph files.

### Look up a line or read just the code

| Goal | Tool | Arguments |
| --- | --- | --- |
| Locate an expression in a folder | `find` | `{"mode":"text","query":"base(item) * 1.2","path":"src"}` |
| Look up related symbols together | `find` | `{"queries":["priceOf","round","total"],"limit":3}` |
| Locate two expressions in one file | `find` | `{"mode":"text","queries":["base(item) * 1.2","return item.price"],"path":"src/price.js"}` |
| Read lines 1 through 5, including the import | `function` | `{"file":"src/price.js","from_line":1,"to_line":5,"numbered":true}` |
| Read a function without its links | `function` | `{"id":"src/price.js#priceOf","fields":["code"]}` |
| Get just its incoming links | `function` | `{"id":"src/price.js#priceOf","fields":["callers"]}` |
| Read a function and a separate line together | `function` | `{"reads":[{"id":"src/price.js#priceOf"},{"file":"src/price.js","from_line":7,"to_line":7}],"format":"source"}` |

Use `find` with `mode: "text"` for constants, variables and expressions. It matches a case-sensitive literal of up to 200 UTF-16 code units on one line, including comments and strings. It returns one result per matching line in file and line order. The first match gives the 1-based column. Long lines show a short excerpt around the match. The optional `path` selects a project-relative file or folder. Both text search and file reads cover only indexed sources.

Without a mode, `find` tries symbols first. When there are no hits and the query fits the text limits, it returns matching locations without source excerpts. Set `mode: "symbol"` to disable this fallback. The default `limit` is 20 and the maximum is 50.

Use either `query` or `queries`. A batch of 1–10 terms shares one mode, path and index check. Each term has its own `limit` per page. `groups` follows input order and includes `total` and `results` even for a miss. The fallback applies separately to each term and marks groups with literal locations as `mode: "text"`. In a batch, text matches use a 1-based `file` number in the current page's `files` list. For example, `file: 1` means `files[0]`. Text searches process all terms together in each file.

With just an `id`, `function` returns metadata and links. Add `code: true` to include source. To select individual fields, use a non-empty `fields` array of `kind`, `file`, `startLine`, `endLine`, `signature`, `doc`, `summary`, `code`, `callers`, `calls`, `entryPoints` or `externalCalls`. The id, version and any ambiguity or refresh notices stay visible.

With `file`, omit `id` and `fields`. This requests source. The JSON reply includes the file's module id. Both forms use absolute 1-based line numbers. An `id` restricts the range to that declaration. An optional `to_line` includes the named line, up to the end of the node or file. Use `numbered: true` for line numbers in the returned code.

Use `reads` for 1–4 source fragments. Give each item an `id` or `file` and optional `from_line` and `to_line` bounds. Omit top-level bounds and `fields`. The default JSON reply has a `reads` array in request order. Only the requested ranges appear. An invalid item or a file that no longer matches the index fails the whole request.

Choose `format: "source"` with `reads`, `file` or `id` for source alone. The first line is a JSON header with `v`, `count` and any notices. Each fragment begins with a one-line JSON header giving its file or id and line bounds. Exactly `toLine - fromLine + 1` literal lines follow, including blanks. Numbering uses the absolute line number and a space. Set `numbered: false` for plain code. Keep the default `format: "json"` when requesting links or metadata.

### Response size and freshness

Each response has one text block. The default format and all errors use compact JSON. The default budget is 16,000 UTF-8 bytes. All tools accept `max_bytes` from 2,000 to 48,000. For grouped or text searches, `overview`, `blast_radius`, `trail` and `changes`, pass `nextCursor` back as `cursor` with the same arguments to continue. Counts cover the full result. In grouped searches `remaining.results` counts matches left across all terms. A page includes at least one item when any remain, even if that item takes it over budget. Start over without the cursor when the project or comparison base changes.

The server returns up to 200 characters per description or signature, five source locations per link and 30 external calls per function. Source comes in whole lines, up to 120 by default. Use `max_lines` to change that count. If `truncated` is true, request source again with `nextLine` as `from_line`. A request with `from_line` omits repeated metadata and links by default. Select them explicitly with `fields` if needed. Large symbol and link lists can be shortened to fit.

All fragments share the line and byte budgets. The server takes one line per fragment in turn. Resume only the truncated fragments, each at its own `nextLine`. If a fragment got no lines, its header omits `toLine` and `nextLine` points to its first requested line. If no fragment can fit a single line the request returns an error. Increase `max_bytes` or request fewer ranges.

Keep the same MCP connection open across tasks. The first tool call builds the graph. Starting a new process builds a new index. Before each subsequent query the server checks file metadata, including project settings and lockfiles. Changes trigger a full rebuild. The server retries once if files change during indexing. Repeat a call marked `unsettled`. A failed rebuild returns an error. Other calls wait while indexing runs. A cancelled build can finish and supply the next call.

For text search the server keeps up to 32 MiB of source text in memory for the current version, measured as UTF-16. It reads additional files from disk and verifies the indexed hash before returning source. The search cache stays out of saved graphs and snapshots.

`v` identifies the indexed version. `rebuilt` marks the first response after a build. After edits, check `sameName` for duplicate declarations, `movedFrom` for a move and `reused` for an ID that now names a different node. The server keeps up to 2,000 departed IDs and 2,000 reuse notices. An ambiguous match asks you to choose again. Metadata checks can miss edits that preserve file metadata, dependency changes inside `node_modules` and changes to configuration outside the project. Restart the MCP process if in doubt.

On Windows with Node 24.15, we sampled 20 functions with incoming links per checkout, without installing the projects’ dependencies. These medians cover repeated calls with the graph in memory. The byte columns compare the first `blast_radius` page with the distinct files containing its returned nodes.

| Checkout | Files | `find` | `blast_radius` | `trail` | Reply | Source files |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Etherpad `761a23d` | 662 | 33.3 ms | 30.4 ms | 30.1 ms | 1.6 KB | 152.8 KB |
| Excalidraw `9743fa5` | 840 | 42.3 ms | 38.9 ms | 37.2 ms | 12.7 KB | 516.4 KB |

The first overview took 6.2 and 11.6 seconds respectively. Three Etherpad and seven Excalidraw responses had more pages. A small file can be shorter than the reply. These measurements describe bytes. They cannot predict which files an agent would read or how many tokens it would use.

### See what the agent received

Activity logging is off by default. Add `--activity` to the MCP server arguments or set `CODEGRAPH_ACTIVITY=1` in its environment. Start `codegraph serve` on the same project with the same ignore masks and data folder. Open **Agent** and select a call to see the recorded nodes, their links in the browser’s graph and the highlighted targets. Each page shows up to 40 nodes. **Follow** switches to the latest call. The browser polls every two seconds while the list is open or Follow is on.

Each call adds one line to `activity/<project>-<path hash>.jsonl` in the [local data folder](#privacy). The log contains symbol queries, read paths or IDs, target IDs, up to 300 returned node IDs, the index version, timing and size measurements. IDs include paths and names. The log omits explicit text queries, queries that returned fallback locations, response text and source bodies. For a mixed batch that includes fallback locations it omits all the terms. When it exceeds 1 MiB, the server keeps the last 300 records. Run `codegraph mcp --clear-activity [dir]` to delete the log for one project.

## The screen

The header and browser tab show the project folder name. On a narrow screen, controls wrap onto extra rows. Long frame titles keep the file name or shorten its middle. Hover over a title for the full path.

- **Click** a function, a file or a folder to highlight its blast radius and see the summary (`Affected: 3 entry points and 4 functions`, `In test files: 1`, `Uses: 2 functions`). Click an empty place to clear it. Click an entry point at the top of a beam to follow its trail.
- In the overview, **double click a file or a folder** to open or close it. When a project has more than 40 files, the first view shows folders.
- **Double click a function** to open the code panel and see its source, direct neighbours, external calls and an **Open in VS Code** link. Click a neighbour to select it. A function that passes another one as a value appears among its callers. A `?` means all links between the two are unsure. The panel lists data readers, data sources and direct import sites separately. If the file changed after indexing the panel offers **Refresh**.
- Press **/** or **Ctrl+K** to search for a function, file or route. You can also paste a node or entry point id or a location such as `server.js:4`. Search shows the total and loads another 40 results as you scroll or navigate with the arrow keys, Page Up or Page Down. Press Enter to select a hit. A function opens its beam, an entry point opens its trail and a file opens in the overview. Picking the same result again brings it back into view.
- **Esc** dismisses the open search results, path chooser or health list. With those closed it closes the code panel, then clears the selection in a beam or overview on the next press.
- **Show full beam** draws the selection, what leads to it and what it uses. The button is disabled when that beam is already open or the selection has more than 40 nodes. Click **N more above** or **N more below** to show the next 40 nodes on that side. The same buttons stay within reach above the graph. **Overview** takes you back.
- **Compact view** opens automatically when the first page has more than 12 nodes and at least 24 unsure links between them. It starts with the targets and their nearest neighbours, normally 12 nodes in all. It keeps sure links between visible nodes and a shortest visible path in each direction, hiding extra dashed links. Turn it off to restore the usual first page and all its links. You can also turn it on manually for a full page of 40 nodes with up to 12 targets. The summary always covers the full result.
- **Sure links only** computes the shadow and the summary from sure links alone. In the full beam the unsure links, and what is reached only through them, leave the canvas as well. In the overview they stay drawn: a dashed link between two nodes that are still lit is then not part of the result, and the number on a link between files still counts its unsure links.
- **Hide tests** takes test files off the canvas and out of the search.
- **Collapse all** closes the files and folders you opened and the extra nodes of a beam.
- **Refresh** indexes the project again. Trail recomputes the steps and closes the source panel so an old line number cannot mark a different call. Select the entry again if Code Graph could not match its handlers.

The marks:

- A solid link represents a call or reference the tool could resolve, a module load or a data read. A **dashed link** marks a possible target. The tool matched the method by name alone or found a possible implementation in a class that extends or implements the declared type, or in an object literal typed for it or a derived interface. A link between two files or folders is dashed only when every link it stands for is unsure.
- A **number on a link** is how many links of the graph it stands for: a link between two files or folders joins all the links between their functions.
- The **number of functions on a file** counts its functions, methods and classes, not its top-level code; the summary counts the top-level code of a file as well.
- The **warning sign** on a function means it makes dynamic calls (`obj[name]()`, `eval`, `require(variable)`), whose target cannot be determined; hold the pointer on it to see how many. Method calls that gave no link for want of a type do not set it.
- `▶` marks an entry point, and on a file, how many entry points it holds.
- The **health badge** counts syntax errors, unresolved project imports, references to non-nodes, skipped files, unmatched ignore masks and excluded browser profiles. Click it for details, including paths, reasons and available line numbers. Click a source location to open it in VS Code. The list also includes dynamic calls and unresolved methods. These two categories do not affect the badge count. A `✓` can still appear when calls went unresolved.

### Following a trail

Try `/items` in the search box and choose the `GET /items` route. Use **Blast radius** and **Trail** to change direction without searching again. A trail starts from one function or one entry point, which can include several handlers. The beam switch is disabled for selections larger than 40 nodes.

The diagram and the **Steps** list use the same step numbers. Open a folded branch to see the other calls in both places. The next page replaces the current 40 steps. On a narrow screen switch between **Steps** and **Diagram**. A dashed arrow marks an unsure link. **Sure links only** recomputes the trail or path.

Select a result to highlight the chain leading to it. A single result is selected automatically. Select a step to open its source at the next call on that chain or the outside call itself. **Show path** in the beam summary lists the affected entry points and their locations. Choose one to see its path to the selection, then use **Back to beam** to return.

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

- Save source files as **UTF-8**. Code Graph cannot decode legacy single-byte encodings such as Windows-1251.
- Use the **top bar** to navigate the graph. View changes are not saved in browser history, so **Back** may leave the app.
- **A call the tool cannot follow gives no link, and a link it has only a name for is drawn dashed.** Where it knows what it left out, it says so: the `Not counted` line of the summary counts the places where a call by name was dropped although one of the functions it could go to is the selection or leads to it, and the health badge counts the imports it did not find and the references it could not link. `Not counted` counts places in the code (a function and a line) for each method name, not calls and not missing callers: two calls of the same name on one line count once, calls of two names on one line count twice, and the place may lie in a function that is already counted as affected.
- **Calls by name on a value without a type** such as `x.save()` get a dashed link to each of one to five matching project methods or properties. Built-in names such as `get`, `find` and `push`, more than five candidates or no candidates give no link. The call counts as an unresolved method, and in `Not counted` when it could reach the selection. Recognized platform methods, Express response parameters and methods on instances created with `new` from a package skip this name match. A package factory can return a project object, so the graph keeps possible links by name for those values.
- **Calls through an interface or object type** can reach an instance method or function field inherited by an implementing class. For `class Editor extends Base implements Actions {}`, an `Actions` call can lead to `Base.run`. An override closer to `Editor` takes precedence for that class. These possible links carry `reason: "dispatch"`. A typed object such as `const a: I = { m() {} }` or `const a = { m() {} } satisfies I` can also supply an implementation. The method needs its own node and the object needs a type at the point where it is written. An object that only matches the shape of `I` gets no link through `I`. The tool can also list implementations used only in tests and ones written for other type arguments.
- **Dynamic calls** (`obj[name]()`, `require(variable)`, `import(variable)`, `eval`, `new Function`) give no link. The function that makes them carries the warning sign. With a literal path, Code Graph can follow a named export taken directly from an awaited import. For example, after `const { run: start } = await import("./lib.js")`, a call to `start()` links to the exported `run` function.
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

### Outside effects and their limits

The code panel lists external calls, including calls to imported packages. The JSON graph keeps the module name, the call name, the full occurrence count and the first 20 distinct source lines per call in `externalCalls`. Trail classifies a subset of these calls as results. It treats `fs` and `node:fs` alike and checks the package name for subpaths such as `pg/lib/client`.

| Result | Examples | Primary |
| --- | --- | --- |
| `database` | `pg`, `mysql2`, `mongodb`, `mongoose`, `@prisma/client`, `knex`, `redis`, `node:sqlite` | Yes |
| `network` | `fetch`, `WebSocket`, `axios`, `node:http.request`, `navigator.sendBeacon` | Yes |
| `files` | `fs.writeFileSync`, `fs.promises.readFile`, `fs-extra` | Writes only |
| `process` | `child_process.spawn`, `execFileSync`, `execa`, `process.exit`, `process.kill` | Yes |
| `response` | Express `res.json`, `res.status(200).send`, `res.redirect`, `res.end` | Yes |
| `storage` | `localStorage.setItem`, `sessionStorage.clear` | Yes |
| `output` | `console.log`, `process.stderr.write` | No |

For files, `access` is `read` or `write` when the method establishes the direction. It stays absent for `open` and for database calls. Code Graph does not parse SQL. A package match can include setup work such as creating a database client. It cannot prove that a query ran, a file changed or a request succeeded.

Code Graph uses installed type declarations to identify methods on package objects. Without types it can follow initializers such as `new Pool()`, `mysql.createPool()` and `await pool.connect()`, including values imported from another project file. Passing an object through a project function, choosing a client with `??` or calling a function returned by a wrapper can hide an operation. For Express the second parameter of a handler or middleware is the response, or the third for a four-parameter error handler. This works without type declarations and regardless of the parameter name. A helper receiving that value as an argument may be missed.

### Limits of the comparison

- A Git comparison uses the same files on disk for paths Git ignores, including `node_modules`. A snapshot records the graph as it was when you saved it. Installing or removing dependencies between a snapshot and a comparison can therefore change the links even if you left the source alone.
- The tool can match a file moved whole or a function whose text has a unique match. The declaration name is part of a function's text, so a rename alone can appear as a removal and an addition. Repeated names can be ambiguous when both the text and the order change.
- **No callers found** describes what the tool could follow in this project. Another project, a framework or a dynamic call may still use the function. The check skips methods and object members. Calls inside an anonymous callback without a node are attributed to its enclosing node.
- **Calls changed** considers only sure calls and references. A change to an unsure link alone does not put the function in that group.
- A syntax error can leave the graph incomplete. Code Graph reports syntax errors found by the TypeScript parser and leaves affected declarations out of the comparison. Type checking, build errors and runtime behaviour remain outside that check.

## Privacy

- The browser server listens on 127.0.0.1 only and refuses a request whose `Host` or `Origin` header names anything but `127.0.0.1` or `localhost`.
- The MCP server uses local pipes. The connected client can send results to its model provider. These can include source returned by `find` in text mode or by `function` with `file`, `reads`, `format: "source"`, `code: true` or a `code` field. Check that client’s privacy settings. Enable [activity logging](#see-what-the-agent-received) only if you want a local record.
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
  "effects": [
    { "kind": "database", "packages": ["@acme/orm"] },
    { "kind": "network", "packages": ["@acme/api-client"] }
  ],
  "trailIgnore": ["src/lib/logger.ts"],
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

- `effects` adds packages to the seven result kinds above. The first matching rule wins. Use package names here, without wildcards.
- `trailIgnore` lists file masks whose own results should stay off trails. Calls through those files still lead to results elsewhere. The graph stores these rules and the matched paths in `settings`. Press **Refresh** after editing the configuration. An invalid kind, list or empty name stops indexing and names the offending field.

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
- `node scripts/check-package.mjs` packs the tool, installs the archive into a new folder outside the repository, runs `codegraph index`, `blast`, `trail`, `trail --to`, `diff`, `snapshot`, `serve` and `mcp` from there and removes what it made. It checks MCP with both generations of the official TypeScript SDK. The last line is `package check: ok` or names the step that failed. On Windows the server check starts the package's `bin` file with Node, because stopping a `.cmd` shim would leave the server running. `npm install` in that folder takes dependencies from npm's cache, or from the registry if they are not there.

## License

MIT, see [LICENSE](LICENSE).
