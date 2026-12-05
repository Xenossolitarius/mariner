# CLI

Command-line interface for Mariner, built with Commander.js 15.

## Entry Point

`main.ts` → `index.ts` — Registers all commands, prints logo, parses args. Binaries exposed as `sail` and `sail-cli` in package.json (also the program name in `--help`).

## Commands (`commands/`)

- `dev` — Start dev server for all discovered microfrontends (default command)
- `build` — Build all microfrontends in parallel via worker pool
- `generate` (in `generate-types.ts`) — Generate `.mariner/mariner.d.ts` from navigator exports
- `serve` — Serve built navigators with per-request cargo injection (`--port`, `--hostname`, `--rootBase`, `--dist`)

All commands follow the pattern: `configure()` first (discovery + selection), then action message, then server creation.

## Interactive Setup (`steps/`)

- `configure.ts` — Orchestrates: mode → setup → select
- `setup.ts` — Calls `getMarinerSetup()` with ora spinner
- `select.ts` — Fleet/navigator filtering + inquirer prompts. Supports `--all`, `--navigator`, `--fleet` flags. inquirer 14 rejects unknown prompt types (the fleet picker is `select`, not the removed `list`), and returns checked choices even when disabled, so only valid projects are pre-checked
- `mode.ts` — Prints selected mode
- `start.ts` — Prints ASCII logo
- `exit.ts` — Logs exit message, calls `process.exit()`

## Messages (`messages/`)

All CLI output strings centralized here. Uses chalk for colors, boxen for boxes.
Includes `SERVER_READY()` for the boxed dev server URL with navigator list.

## Console Output

Uses `chalk` 6.x for colors, `ora` 10.x for spinners, `boxen` 9.x for terminal boxes, `inquirer` 14.x for prompts. All are devDependencies bundled into `dist/cli/index.mjs`.
