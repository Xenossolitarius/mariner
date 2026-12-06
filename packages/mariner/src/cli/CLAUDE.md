# CLI

Command-line interface for Mariner, built with Commander.js 15 and `@clack/prompts` 1.x.

## Entry Point

`main.ts` → `index.ts` — `run(argv)`: an unknown command fails with a suggestion (`args.ts` `unknownCommand`; dev is the default command, so commander alone would call it "too many arguments"); plain `sail` in an interactive terminal (`opensGuidedFlow`) runs the guided flow, which returns the arguments to parse; otherwise the arguments are parsed as typed. Any error is reported by `reportError` (`errors.ts`) and exits 1. A `preAction` hook prints the logo and the clack intro (`sail dev · Working in: …`) before a command runs (not for `--help`/`--version`/usage errors, nor for `QUIET_COMMANDS`: `completion` and `complete`, whose output a shell reads); with `--json` it first reserves stdout (`reserveStdout`), so the logo, the frame and everything else go to stderr. Binaries exposed as `sail` and `sail-cli` in package.json (also the program name in `--help`).

## Commands (`commands/`)

- `program.ts` — the program's settings, imported first by `commands/index.ts`: commands copy `showSuggestionAfterError`, `configureHelp` (colored help, `help.ts` `helpStyles`) and `configureOutput` when they are created. The top-level help lists the guided setup, the `SAIL_*` variables and examples
- `help.ts` — `helpStyles` (styleText hooks: titles, commands, options, arguments), `helpSection(title, lines)`, `addExamples(command, [line, what][])` (an Examples section per command)
- `dev` — Start dev server (default command). `dev(options, command)` is exported. Creates the live printer (`consoleLabels(apps)`: apps, shared fleets, `_shared`, `mariner`), passes `onEvent: printer.event` and `requestLog: --debug` to `createDevServer`, then `startDevConsole()` with `--open` and `t`'s type generation (`createTypeGeneratorServer` with the `generate` env, its lines through the console)
- `build` — Build via worker pool; `--ssr`, `--public-url <origin>` (`checkPublicUrl` → `CliError` before the build starts), `--json` (`jsonReport(report)` on stdout through `writeStdout`; the progress goes to stderr as plain lines). After discovery it `wrapUp`s the session (no outro: the task list continues the frame), loads `progress/build` (lazy chunk), passes `onEvent: printer.event` to `createBuildServer`, `printer.finish(report)`, and sets `process.exitCode = buildExitCode(report)` (1 when `!report.ok`). No `SAIL_JSON`: it changes what stdout carries
- `generate` (in `generate-types.ts`) — Generate `.mariner/mariner.d.ts` from navigator exports, with `progress/generate`'s task list (`onEvent`); exit 1 when an app failed
- `completion` (in `completion.ts`) — `sail completion <shell>` (`SHELLS`: zsh, bash, fish, powershell) prints the script; the hidden `complete [words...]` (`allowUnknownOption`) is what the scripts call on Tab. Both load `completion/tab.ts` lazily
- `serve` — Serve built navigators (`--port`, `--hostname`, `--rootBase`, `--dist`; reads `{dist}/{rootBase}`, `CliError` when missing); checks the port first
- `map` — Write `importmap.json`/`importmap.js` for `{dist}/{rootBase}`; `CliError` (exit 1) on missing navigators/shared packages, no apps, a bad URL. No prompts, so no `--yes`
- `create [name]` — a new app from a template (`create/`, a lazy chunk): `--framework` (choices), `--language`/`--ts`/`--js` (conflicting), `--fleet` (conflicts `--new-fleet`), `--new-fleet`, `--fleet-mode` (choices), `--shared` (`parseNames`), `--cargo`, `--dir`, `--yes`. No `Session` from `createSession`/`handOver`: it asks its own questions and prints its own summary
- `doctor` — checks the workspace (`doctor/`, a lazy chunk): `--port`/`--hostname` (dev's defaults), `--dist`, `--rootBase`, `--json`. Exit 1 when a check fails

`commands/options.ts` registers options by what they belong to: `selectionOptions()` (`-f/--fleet`, `-a/--all`, `-m/--mode`, `-n/--navigator`, `-b/--rootBase`: dev, build, generate), `portOption()`, `hostnameOption()` (dev, serve, doctor), `threadsOption()` (build, generate), `jsonOption()` (build, doctor), `publicUrlOption()` (build, map), `distOption()`/`rootBaseDefaultOption()` (serve, map, doctor), `yesOption(command, description?)` (`-y, --yes`: every command that can prompt; `create` describes what its defaults are), `openOption()` (`-o, --open [url]`: dev; `parseOpen`: no value/`1`/`true`/`yes` → `true`, `0`/`false`/`no` → `false`, a `/path` or an http(s) URL, else `InvalidArgumentError`). Parsers: `normalizeRootBase` (surrounding slashes dropped), `parsePort` (1–65535), `parseThreads`, `parseNames` (`-n app1,app2`, repeatable, each name once). `commandEnv(name, mode?)` is the Vite `{ command, mode }` a command loads apps with.

**Env defaults**: options with a value take a default from `ENV` (`SAIL_FLEET`, `SAIL_MODE`, `SAIL_ROOT_BASE`, `SAIL_PORT`, `SAIL_HOSTNAME`, `SAIL_PUBLIC_URL`, `SAIL_DIST`, `SAIL_THREADS`, `SAIL_OPEN`) via `Option.env()`; a flag wins. The prefix is `SAIL_`, not `MARINER_`: Vite's `loadEnv` copies `MARINER_*` (the apps' `envPrefix`) into `import.meta.env`, so CLI settings would leak into app code.

All server commands follow one pattern: `createSession(command, options)`, `configure(env, options, session)` (discovery + selection, returns the `AppSelection`), `resolvePort(session, …)` (dev, serve), `handOver(session, command, STARTING_…)` (dev, serve: prints the command line for next time after prompts, remembers the answers, closes the clack frame; build and generate `wrapUp` instead, as their task list continues the frame), then `createDevServer` / `createBuildServer` / `createTypeGeneratorServer` with `{ ...apps, env, rootBase, …the command's own options }`. The CLI prints the ready box from what the server returns (`sail serve`: `{ url, bases }`; `sail dev`: the `DevServer` handle, see below): the server never imports CLI messages.

## Build and generate progress (`progress/`)

What `sail build` and `sail generate` print while they run, from the server's events (`BuildEvent`, `GenerateEvent`); the server never imports CLI code. Lazy chunks (dynamic `import()` in the commands).

- `format.ts` — `formatBytes` (SI, as Vite: `6.54 kB`), `formatDuration` (`38 ms`, `1.2 s`, `2 m 05 s`), `plural`, `joinParts`, `fitLine(line, width)` (cut to the width, ANSI kept and not counted, reset when it cuts a styled line), `SYMBOLS` (`✔ ▲ ✖`, ASCII fallbacks; the doctor's checklist uses them too)
- `task-list.ts` — `createTaskList({ output, limit, interval, now, capture })`: lines printed for good grow from the top (`print`), a live part at the bottom (each running task: spinner, title, elapsed, its last `limit` output lines; `… N more` past the terminal's height; a dim footer) is redrawn in place (`ESC[nF ESC[J`, every line cut to `columns - 1`). A task's new lines show on the next spinner frame. `end(id, text)` prints its outcome above the live part. While it draws it takes over stdout/stderr when they are TTYs (`capture`): another writer's lines go above the live part. Hides the cursor; `stop()` shows it and gives the streams back
- `build.ts` — `createBuildPrinter({ live, stdout, stderr, list })` → `{ event, finish, stop }`. Live: `◇  Building 8 apps on 4 threads`, `waiting: …` footer, a row per app as its task ends (`✔`/`▲`/`✖` + `sizeColumns` (entry size, gzip) + time + fleet), warnings under their app, sourced ones as `▲ source: message`, a failed task's kept output and error, the `_shared` task, `◇  _shared: vue@3 · …   import map: N entries` (or the skip/failure line), then `└  Done in … · N warnings` / red `Build failed: …`. Plain: `built   app1  …` / `failed  app1  failed in …` on stdout, `warning: who: …`, a failure's output (`  line`) and `error: task: …` on stderr, `_shared: vue@3 (3.5.47) · … · 86 ms`, `import map: dist/importmap.json · N entries`, the summary (stdout when ok, stderr otherwise). `sizeColumns`, `appColumns` (and `SYMBOLS`, re-exported)
- `generate.ts` — `createGeneratePrinter(…)`: the same for type generation (`– app  JavaScript: no types` rows, `◇  .mariner/mariner.d.ts: N apps`, `Kept the last .mariner/mariner.d.ts: an app failed`)

## Shell completion (`completion/tab.ts`)

On `@bomb.sh/tab` (devDependency, bundled; lazy chunk). Its commander adapter is not used: it registers its own `complete`/`completion` commands on the program, which must exist before tab loads (`sail --help` lists `completion`). `completionTree(program, sources, typed)` builds tab's tree from commander's definitions: visible commands, each with its own options (`optionLookupMode = 'local'`; the root also gets the default command's), `argChoices` and `help [command]` → the command names. `optionValues(sources, typed)`: `navigator` (comma lists, `commaList`: the next name after the ones typed, `--navigator=` too), `shared` (`sail create --shared`: `SHARED_OFFERS` from `create/choices.ts`, a comma list too), `fleet` (described `mode: apps`), `mode`. Options with commander `choices` (`--framework`, `--language`, `--fleet-mode`) offer them. `workspaceSources(cwd)` reads them with `setup/names.ts` (no config loaded, no Vite started). `complete(program, words, sources)` prints tab's protocol (`value\tdescription` lines, `:directive`); `printScript(shell)` the script (it calls `sail complete -- <words>`).

## Create (`create/`)

`sail create`'s lazy chunk. `commands/create.ts` only registers the options (from the import-free `create/choices.ts`: `FRAMEWORKS`, `LANGUAGES`, `FLEET_MODES`, `SHARED_OFFERS`, which completion reads too).

- `answers.ts` — `CreateAnswers` (`name`, absolute `dir`, `framework`, `language`, `fleet`: `none`/`join`/`new` with its mode, `shared`, `cargo`), `CreateWorkspace`. Checks shared by flags and prompts: `nameProblem` (`^[a-z0-9][a-z0-9_-]*$`, slugify leaves it as it is, not an app's name), `fleetNameProblem`, `sharedProblem` (package names), `dirProblem` (inside the working directory, not in `node_modules` or a top-level `dist`, not inside an app, new or empty). `defaultParent(cwd, apps)`: the folder holding most apps
- `create.ts` — `readCreateContext(cwd)` (`scanApps`, fleet.config.json's text and fleets), `answersFromFlags` (each flag checked, `CliError` + hint), `defaultAnswers` (no prompts: name and framework required, `NAME_REQUIRED`/`FRAMEWORK_REQUIRED` + `CREATE_HINT`), `askAnswers(session, given, context)` (clack `group`, one question per missing answer; a broken fleet.config.json skips the fleet question with a warning), `planApp` (versions, Golar when TypeScript ≥ 7, a shared package's peers), `createArgs` (the command line without prompts), `writeApp` (the fleet.config.json edit is made and checked before any file is written; any error rolls back: `CREATE_FAILED`), `nextSteps` (install where the workspace lists the folder: `pnpm-workspace.yaml` or `package.json` `workspaces`; `NOT_IN_WORKSPACE` otherwise), `create(name, options, command)`. Remembers `framework` and `language` (`sail-choices.json`) after prompts
- `templates.ts` — `appFiles(plan, extra)`: every file as a string (package.json, `mariner.config` with `defineMarinerConfig()`, navigator, component, cargo, tsconfig.json as the playground apps have it, `src/vite-env.d.ts`, `golar.config.ts`), oxfmt-clean. `appPackages(plan, extra)`
- `versions.ts` — `readWorkspaceVersions(cwd, appRoots)` (the apps' ranges, the root's, pnpm's default `catalog:`, whether mariner-fe's sources are in the workspace), `pickVersion` (most common app range, ties to the newer; root; `catalog:`; mariner-fe `workspace:*` or `^` the running version; `DEFAULT_VERSIONS`), `parseCatalog`, `parseWorkspacePackages`, `inWorkspacePackages` (pnpm globs, `!` excludes), `peersOf`
- `fleet-config.ts` — `addToFleetConfig(text, app, choice)`: edits the text (`parseSpans`, a JSON parser with offsets) so the file keeps its formatting (inline or one-per-line `apps`, indentation, CRLF); validated with `parseFleetConfig` before and after; throws rather than write a broken config
- `writer.ts` — `createWriter()`: `create` (exclusive `wx` writes, folders noted), `replace` (keeps the old content), `rollback` (restores, removes files, then the folders it made when empty)

## Doctor (`doctor/`)

`sail doctor`'s lazy chunk. Nothing starts a server or builds.

- `types.ts` — `DoctorStatus` (`ok`/`warn`/`fail`/`skip`), `DoctorGroup`, `DoctorCheck` (`id`, `group`, `status`, `title`, `details`, `fix?`), `DoctorReport` (`version: 1`, `ok`, `cwd`, `totals`, `checks`); exported (type-only) from `mariner-fe`
- `workspace.ts` — `readDoctorWorkspace(cwd, env)`: `scanApps`, then each config loaded on its own (`loadMarinerConfigFile(env, root, 'silent')`, in parallel; a failure is that app's `configError`), the app named as discovery names it; fleet.config.json's text, fleets and problem
- `checks.ts` — one function per check, from a `DoctorContext` (the workspace + `node`, `cli` package.json, `port`, `hostname`, `distRoot`, `now`, `portFree`: tests pass their own). `DOCTOR_GROUPS` lists them in order: environment (Node vs `engines`, each TS app's TypeScript vs the peer), workspace (apps, configs, navigators, names, `defineConfigCheck` via `keepsExports(config)`: `build.rolldownOptions.preserveEntrySignatures` set, read from the loaded config; fleet config, fleet apps via `steps/setup.ts` `fleetAppProblems`, each app's Vite vs the peer), shared (installed, ranges: the highest installed per `name@line` against each app's range, `rangeMismatchMessage`), dev (port, HMR block via `getHmrPortBase`, the cached certificate's `validTo` vs its file's ctime), types (`.mariner/mariner.d.ts` declares each TS app, newer than its navigator), build (`importmap.json` names each built app, newer than its manifest)
- `printer.ts` — `createDoctorPrinter({ live, stdout, stderr, list })`: live, a task list per group (`◇  Workspace`, `✔`/`▲`/`✖`/`–` lines, details and `fix:` under problems, `└  1 problem · 1 warning`); plain, `Workspace` then `  fail  title`, details and `fix:` indented, the summary on stdout (stderr when a check failed)
- `doctor.ts` — `runDoctor(cwd, settings, hooks)`, `doctorReport`, `doctorJson`, `doctor(options)` (`--json`: the checklist as plain lines on stderr, the report through `writeStdout`; `process.exitCode` 1 when not ok)

`utils/package-manager.ts`: `packageManager(cwd, env)` (lock files, else `npm_config_user_agent`, else npm) and `addCommand` (`pnpm add -D x`), for the fixes and next steps.

## Version (`version.ts`)

`cliPackage()`: mariner-fe's own package.json (`version`, `root`, `engines`, `peerDependencies`), found by walking up from the module to the first package.json named `mariner-fe` (Rolldown may put the module in `_chunks/`), read at runtime: the release stamps the version after the build. `cliVersion()` is `--version`; `sail doctor` checks against `engines` and the peers; `sail create` writes `^version` outside the monorepo.

## Errors (`errors.ts`)

`CliError(message, hint?)` — an expected failure: printed as `Error: message` + the hint (what to run next), no stack, exit 1. `reportError(error)` prints any error (a stack for unexpected ones). Commander's own usage errors (unknown option, invalid value) keep commander's format, in red.

## Prompts (`prompt/`)

Reusable pieces for any command that asks something (`sail create` included):

- `session.ts` — `Session`: the prompts of one run (`select`, `multiselect`, `autocompleteMultiselect`, `confirm`, `text`, wrapping clack). Each throws when it cannot prompt (`canPrompt`: interactive and no `--yes`), so a command never prompts by accident; a canceled prompt (`isCancel`) → clack `cancel('Canceled')` + exit 130. `answer(values)` records what a prompt chose by option name, `assume(values)` what `--yes` took. `createSession(command, options)`, `wrapUp` (`↳ next time: sail …` + `saveChoices`, or `↳ --yes ran: …`), `handOver` (wrapUp + outro)
- `command-line.ts` — `typedValues(command)` (source `cli`), `toArgv(command, values)` (option order, short flags, skips defaults unless an env var overrides them, skips `--yes`), `formatCommandLine(args)` (POSIX quoting), `commandLine(command, values)`
- `choices.ts` — remembered answers per workspace in `node_modules/.mariner/sail-choices.json` (`{ last?, commands: { dev: {…} } }`): `readChoices(cwd?)` (malformed → empty), `saveChoices(command, values, { last?, cwd? })` (merges; `undefined` forgets a key; write errors ignored)
- `selection.ts` — app/fleet selection as flags (`SelectionFlags`): `runnableNames`, `fleetApps`, `selectedApps`, `selectionFlags` (the shortest flags for a set of apps: `{ fleet }`, `{ all }`, `{ navigator }`), `rememberedSelection` (drops apps/fleets that no longer exist), `answerOf`, `askFleet` (optional "No fleet"), `askApps` (filterable multiselect, invalid apps disabled, hint = fleets · folder), `askSelection` (fleet, then apps preselected)
- `suggest.ts` — `editDistance`, `suggest(input, candidates)` (commander-like: distance ≤ 3 and similarity > 0.4, or a prefix of 2+ chars), `didYouMean`

## Guided flow (`flow/guided.ts`)

`guidedFlow(program)`: plain `sail` in an interactive terminal. Asks the command (`FLOW_COMMANDS`: `create` first, `doctor` last; both are `ONE_OFF`: never the preselected one, and not saved as `last`), the selection for dev/build/generate (skipped with one app, or when `SAIL_FLEET` is set), then the command's `QUESTIONS` (each an option; skipped when its env var is set; busy ports refused). Returns `[name, ...toArgv(command, values)]`, which `run()` parses like typed arguments, so the commands' own actions run unchanged. Saves the answers with `last: true` and prints `↳ next time: …`.

Interactive means: stdin and stdout are TTYs, `CI` is unset (or `''`/`0`/`false`) and `TERM` is not `dumb` (`ui/terminal.ts` `isInteractive`). Otherwise plain `sail` runs `sail dev`.

## Steps (`steps/`)

- `configure.ts` — `configure(env, selection, session)`: mode → setup → select, then `resolveFleetGroups()` (from `setup/fleet.ts`) when a fleet was selected. Returns `{ setup, projects, fleetGroups }`
- `setup.ts` — `getMarinerSetup()` behind a clack spinner (`Found 8 navigators · fleets: …`), cached per command and mode (`resetDiscovery()`); `CliError` without navigators; warns `global.fleetProblem` and fleet apps the workspace lacks (with did-you-mean; `fleetAppProblems(fleets, names)`, which `sail doctor` reuses)
- `select.ts` — `select(setup, options, session)`: `--all` > `--navigator` > `--fleet` > the only app > ask (`askSelection`) / `--yes` (remembered, else all) / `CliError` naming the flags. Unknown names: in a terminal a warning with did-you-mean, then the picker (known + closest preselected); otherwise `CliError` with the hint. Apps without a navigator are skipped with a note naming the folder
- `port.ts` — `isPortFree`, `findFreePort(port, hostname, tries = 20)`, `resolvePort(session, port, hostname)`: busy → confirm the next free one / `--yes` takes it / `CliError` naming it
- `mode.ts` — notes an explicit `--mode`
- `start.ts` — the logo + tagline in a clack box, once, only when interactive (the logo only when the terminal is wide enough)
- `exit.ts` — Ctrl+C: `Mariner exiting...`, restores the cursor, `process.exit()`. `onExit(cleanup)` registers what runs first (returns its unregister; errors ignored): the dev console leaves raw mode there

## UI (`ui/`)

- `terminal.ts` — `isCI(env)`, `isInteractive({ stdin, stdout, env })`
- `style.ts` — `style(format, text, stream = stdout)` / `styleErr` over `util.styleText`, which drops colors for non-TTY streams and honors `NO_COLOR`/`FORCE_COLOR`. Named colors only (no hex: Node 22). `hasColors(stream)`; `labelColor(name)`: a stable color per app label (hash into `LABEL_COLORS`)
- `stdout.ts` — `replaceWrite(stream, replace)` (puts a `write` in place, the undo restores exactly what was there), `reserveStdout()` / `writeStdout(text)` / `releaseStdout()` / `stdoutReserved()`: `--json` keeps stdout for the report, everything else written there goes to stderr
- `output.ts` — `ui.intro/outro/info/step/success/warn/error(message, hint?)`: clack's framed log when interactive, plain `console` lines otherwise (`Warning: …`, `Error: …` + hint). `createSpinner()` (clack spinner, or a plain line). `renderBox(content, title, options)`: a clack `box` rendered to a string. `terminalColumns(stream)`: `columns || 80` (a pty can report 0 columns, which broke boxes)

## Messages (`messages/`)

All CLI output strings, grouped (`create.ts` and `doctor.ts` hold `sail create`'s and `sail doctor`'s, loaded only by their chunks): guided flow questions, discovery and selection (with the hints naming flags), ports, commands, build and generate progress (`BUILDING`, `WAITING`, `FAILED_IN`, `SHARED_*`, `IMPORT_MAP_*`, `BUILD_DONE`, `BUILD_FAILED`, `GENERATING`, `TYPES_*`, `GENERATE_*`), ready boxes (`SERVE_READY`: a box when interactive, `Title: url` + navigator lines otherwise; `DEV_READY(url, apps, shared)`: per app name, mode (`isolated`/`fleet X`), navigator, then `_shared` packages; plain `Mariner Dev: url` + aligned lines otherwise), import map, and the dev console (`SHORTCUTS_HINT`, `SHORTCUTS_HELP`, `OPENING`/`OPEN_HINT`/`OPEN_FAILED`, `RESTARTING`/`RESTARTED`/`RESTART_FAILED`, `BUSY`, types, `REQUEST_LOG`, `CARGO_RAN`/`CARGO_FAILED`, `NAVIGATOR_RELOADED`, `SHARED_BUILT`/`SHARED_FAILED`, `REQUEST_LINE`).

## Live dev console (`live/`)

What `sail dev` does once its server listens. The server exposes data and hooks (`DevEvent`s via `onEvent`, the `DevServer` handle: `url`, `indexUrl`, `apps`, `sharedPackages()`, `requestLog`/`setRequestLog`, `restart`, `close`); everything here formats and reads keys.

- `log.ts` — `createLivePrinter({ labels, stdout, stderr, now })` → `{ line, event }`: `HH:MM:SS [label]` padded to the longest label, label in `labelColor` (`mariner` gray); info → stdout, warn/error → stderr (yellow/red text; without colors ANSI stripped and `warning: `/`error: ` prefixed); multi-line messages indented under the first. `describeEvent(event)` turns a `DevEvent` into a line (request, cargo, navigator reload, shared build/error, Vite log)
- `shortcuts.ts` — `bindShortcuts(shortcuts, { input, interactive, onInterrupt, onError })`: own implementation (not Vite's `bindCLIShortcuts`). Does nothing unless interactive and stdin is a TTY with `setRawMode`; then `emitKeypressEvents`, raw mode, case-insensitive keys, Ctrl+C/Ctrl+D → `onInterrupt`, other ctrl/meta keys ignored, action errors/rejections → `onError`. Returns an idempotent unbind (raw mode off, stdin paused)
- `open.ts` — `openTarget(open, server)` (URL, `/path` on the dev server, or the index page), `opener(url, platform, env)` (`BROWSER`, `BROWSER=none` → null, `open`/`explorer.exe`/`xdg-open`), `openBrowser(url)` → `Promise<boolean>` (detached, unref'd)
- `dev-console.ts` — `devConsoleActions(server, options)` (h, o, u, r, t, l, c, q; restart and types refuse a second run while one is running) and `startDevConsole(server, options)`: binds the keys first (so an early key is not echoed), registers the unbind with `onExit`, prints `DEV_READY` (+ the shortcuts line when interactive), and opens `--open`'s page. Without a terminal: the plain ready lines, stdin never touched (E2E and process managers rely on it)

## Console Output

`util.styleText` for colors, `@clack/prompts` for prompts, spinner, boxes and the intro/outro frame. `selfsigned` (for `--https`) is imported lazily in `server/dev/https.ts`, so its X.509 libraries load only then. All are devDependencies bundled by obuild into `dist/cli/index.mjs` + `dist/_chunks/libs/`. Unit tests mock `@clack/prompts` (`vi.mock(..., importOriginal)` keeping `isCancel`/`CANCEL_SYMBOL`).
