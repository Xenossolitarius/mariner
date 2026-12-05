# CLI

Command-line interface for Mariner, built with Commander.js 15.

## Entry Point

`main.ts` → `index.ts` — Registers all commands, prints logo, parses args. Binaries exposed as `sail` and `sail-cli` in package.json (also the program name in `--help`).

## Commands (`commands/`)

- `dev` — Start dev server for all discovered microfrontends (default command)
- `build` — Build all microfrontends in parallel via worker pool; `--ssr`, and `--public-url <origin>` (validated by `normalizePublicUrl` before the build starts)
- `generate` (in `generate-types.ts`) — Generate `.mariner/mariner.d.ts` from navigator exports
- `serve` — Serve built navigators with cache headers and per-request `cargo-data.js` (`--port`, `--hostname`, `--rootBase`, `--dist`; reads `{dist}/{rootBase}`)
- `map` — Write `importmap.json`/`importmap.js` for `{dist}/{rootBase}` (`--rootBase`, `--public-url`, `--dist`); exit code 1 on missing navigators/shared packages, no apps, or a bad URL

`--rootBase` is parsed by `normalizeRootBase` (`commands/options.ts`) in every command: surrounding slashes are dropped, since URLs are built as `/${rootBase}/…`.

`commands/options.ts` registers options by what they belong to: `selectionOptions()` (`--fleet`, `--all`, `--mode`, `--navigator`, `--rootBase`: dev, build, generate), `portOption()` (dev, serve), `threadsOption()` (build, generate). `--hostname`/`--https`/`--debug` are dev's own, `--ssr`/`--public-url` build's.

All server commands follow the pattern: `configure(env, selection)` first (discovery + selection, returns the `AppSelection`), then action message, then `createDevServer` / `createBuildServer` / `createTypeGeneratorServer` with `{ ...apps, env, rootBase, …the command's own options }`. The CLI prints the dev server's ready box from what `createDevServer` returns (`{ url, bases }`): the server never imports CLI messages.

## Interactive Setup (`steps/`)

- `configure.ts` — `configure(env, selection)`: mode → setup → select, then `resolveFleetGroups()` (from `setup/fleet.ts`) when a fleet was selected, by name or interactively. Returns `{ setup, projects, fleetGroups }`
- `setup.ts` — Calls `getMarinerSetup()` with ora spinner
- `select.ts` — Fleet/navigator filtering + inquirer prompts. Supports `--all`, `--navigator`, `--fleet` flags; returns `{ projects, fleet }`. Apps without a navigator are skipped with a note, an unknown fleet name or an empty selection exits, a workspace with one app selects it. inquirer 14 rejects unknown prompt types (the fleet picker is `select`, not the removed `list`), and returns checked choices even when disabled, so only valid projects are pre-checked
- `mode.ts` — Prints selected mode
- `start.ts` — Prints ASCII logo
- `exit.ts` — Logs exit message, calls `process.exit()`

## Messages (`messages/`)

All CLI output strings centralized here. Uses chalk for colors, boxen for boxes.
Includes `SERVER_READY()` for the boxed dev server URL with navigator list.

## Console Output

Uses `chalk` 6.x for colors, `ora` 10.x for spinners, `boxen` 9.x for terminal boxes, `inquirer` 14.x for prompts. All are devDependencies bundled into `dist/cli/index.mjs`.
